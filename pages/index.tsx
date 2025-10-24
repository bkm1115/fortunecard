/**
 * Supabase SQL (demo-grade):
 * create table if not exists public.scores (
 *   id uuid primary key default gen_random_uuid(),
 *   value integer not null,
 *   created_at timestamptz not null default now(),
 *   ip text
 * );
 * alter table public.scores enable row level security;
 * create policy "public can insert" on public.scores for insert with check (true);
 * create policy "public can read"   on public.scores for select using (true);
 * create index if not exists scores_value_desc_idx on public.scores (value desc, created_at asc);
 *
 * ⚠️ Production: tighten RLS to authenticated users and validate inputs server-side.
 */

import Head from 'next/head';
import { useCallback, useEffect, useRef, useState } from 'react';
import supabase from '../lib/supabaseClient';

type LeaderboardEntry = {
  player: string;
  best_value: number;
  best_at: string | null;
  rank: number;
  tieCount: number;
};

type RawScoreRow = {
  ip: string | null;
  value: number | null;
  created_at: string | null;
};

type StatusKind = 'idle' | 'error' | 'success';

const STORAGE_KEY = 'card-challenge-best-stage';
const PLAYER_ID_KEY = 'card-challenge-player-id';
const DEAL_BASE_MS = 500;
const DEAL_PER_CARD_MS = 90;
const EXTRA_SHUFFLE_DELAY_MS = 700;

const initialHint =
  '카드를 클릭하거나 탭해서 선택하세요. 당첨을 고르면 다음 단계로 진행됩니다.';

export default function HomePage() {
  const [currentStage, setCurrentStage] = useState(1);
  const [bestStage, setBestStage] = useState(0);
  const [hint, setHint] = useState(initialHint);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [statusMessage, setStatusMessage] = useState('상위 3개 점수가 실시간으로 갱신됩니다.');
  const [statusKind, setStatusKind] = useState<StatusKind>('idle');
  const [playerId, setPlayerId] = useState('');
  const [playerRankText, setPlayerRankText] = useState('');

  const deckRef = useRef<HTMLDivElement>(null);
  const restartButtonRef = useRef<HTMLButtonElement>(null);
  const templateRef = useRef<HTMLTemplateElement>(null);

  const currentStageRef = useRef(1);
  const bestStageRef = useRef(0);
  const timersRef = useRef<number[]>([]);
  const playerIdRef = useRef('');

  const clearTimers = useCallback(() => {
    if (typeof window === 'undefined') {
      return;
    }
    timersRef.current.forEach((id) => window.clearTimeout(id));
    timersRef.current = [];
  }, []);

  const schedule = useCallback((callback: () => void, delay: number) => {
    if (typeof window === 'undefined') {
      return;
    }
    const timerId = window.setTimeout(() => {
      timersRef.current = timersRef.current.filter((id) => id !== timerId);
      callback();
    }, delay);
    timersRef.current.push(timerId);
  }, []);

  const persistBestStage = useCallback((value: number) => {
    if (typeof window === 'undefined') {
      return;
    }
    try {
      window.localStorage.setItem(STORAGE_KEY, String(value));
    } catch (error) {
      console.warn('최고 단계 정보를 저장하지 못했습니다.', error);
    }
  }, []);

  const loadLeaderboard = useCallback(async () => {
    const { data, error } = await supabase
      .from('scores')
      .select('ip, value, created_at')
      .order('value', { ascending: false })
      .order('created_at', { ascending: true })
      .limit(2000);

    if (error) {
      console.error('Failed to load leaderboard', error);
      setStatusMessage('리더보드를 불러오지 못했습니다.');
      setStatusKind('error');
      return;
    }

    if (!data || data.length === 0) {
      setLeaderboard([]);
      setPlayerRankText('');
      return;
    }

    const typedData = data as RawScoreRow[];

    const perPlayer = new Map<string, { best_value: number; best_at: string | null }>();

    typedData.forEach((row) => {
      const playerId = typeof row.ip === 'string' && row.ip.trim().length > 0 ? row.ip.trim() : null;
      const value = typeof row.value === 'number' ? row.value : Number(row.value ?? NaN);
      const createdAt = row.created_at ?? null;

      if (!playerId || !Number.isFinite(value)) {
        return;
      }

      const existing = perPlayer.get(playerId);
      if (!existing || value > existing.best_value) {
        perPlayer.set(playerId, { best_value: value, best_at: createdAt });
      } else if (value === existing.best_value) {
        const existingTime = existing.best_at ? Date.parse(existing.best_at) : Number.POSITIVE_INFINITY;
        const candidateTime = createdAt ? Date.parse(createdAt) : Number.POSITIVE_INFINITY;
        if (candidateTime < existingTime) {
          perPlayer.set(playerId, { best_value: value, best_at: createdAt });
        }
      }
    });

    if (perPlayer.size === 0) {
      setLeaderboard([]);
      setPlayerRankText('');
      return;
    }

    const normalized = Array.from(perPlayer.entries()).map(([player, stats]) => ({
      player,
      best_value: stats.best_value,
      best_at: stats.best_at
    }));

    normalized.sort((a, b) => {
      if (b.best_value !== a.best_value) {
        return b.best_value - a.best_value;
      }
      const aTime = a.best_at ? Date.parse(a.best_at) : Number.POSITIVE_INFINITY;
      const bTime = b.best_at ? Date.parse(b.best_at) : Number.POSITIVE_INFINITY;
      return aTime - bTime;
    });

    const valueCounts = new Map<number, number>();
    normalized.forEach((row) => {
      valueCounts.set(row.best_value, (valueCounts.get(row.best_value) ?? 0) + 1);
    });

    const ranked: LeaderboardEntry[] = [];
    let previousValue: number | null = null;
    let currentRank = 0;

    normalized.forEach((row, index) => {
      if (previousValue === null || row.best_value < previousValue) {
        currentRank = index + 1;
        previousValue = row.best_value;
      }

      ranked.push({
        ...row,
        rank: currentRank,
        tieCount: valueCounts.get(row.best_value) ?? 1
      });
    });

    setLeaderboard(ranked.slice(0, 3));
    setStatusKind((prev) => (prev === 'error' ? 'idle' : prev));

    const playerKey = playerIdRef.current;
    if (!playerKey) {
      setPlayerRankText('');
      return;
    }

    const playerRow = ranked.find((entry) => entry.player === playerKey);
    if (!playerRow) {
      setPlayerRankText('');
      return;
    }

    if (playerRow.best_value > bestStageRef.current) {
      bestStageRef.current = playerRow.best_value;
      setBestStage(playerRow.best_value);
      persistBestStage(playerRow.best_value);
    }

    const rankLabel =
      playerRow.tieCount > 1
        ? `공동 ${playerRow.rank}위 (${playerRow.tieCount}명)`
        : `${playerRow.rank}위`;
    setPlayerRankText(`${rankLabel} · 최고 단계 ${playerRow.best_value}`);
  }, [persistBestStage]);

  const submitScore = useCallback(
    async (newScore: number) => {
      let playerKey = playerIdRef.current;

      if (!playerKey) {
        playerKey = createClientId();
        playerIdRef.current = playerKey;
        setPlayerId(playerKey);
        if (typeof window !== 'undefined') {
          try {
            window.localStorage.setItem(PLAYER_ID_KEY, playerKey);
          } catch (error) {
            console.warn('플레이어 ID를 저장하지 못했습니다.', error);
          }
        }
      }

      setStatusMessage('최고 기록을 리더보드에 반영 중입니다...');
      setStatusKind('idle');

      try {
        const payload: { value: number; ip: string } = {
          value: newScore,
          ip: playerKey
        };

        const { error } = await supabase.from('scores').insert(payload);
        if (error) {
          console.error('Failed to insert score', error);
          setStatusMessage('리더보드 등록에 실패했습니다. 콘솔을 확인해 주세요.');
          setStatusKind('error');
          return;
        }

        setStatusMessage('최고 기록이 리더보드에 반영되었습니다!');
        setStatusKind('success');
        loadLeaderboard();
      } catch (error) {
        console.error('Unexpected error while submitting score', error);
        setStatusMessage('리더보드 등록 중 오류가 발생했습니다.');
        setStatusKind('error');
      }
    },
    [loadLeaderboard]
  );

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    let stored = window.localStorage.getItem(PLAYER_ID_KEY);
    if (!stored) {
      stored = createClientId();
      try {
        window.localStorage.setItem(PLAYER_ID_KEY, stored);
      } catch (error) {
        console.warn('플레이어 ID를 저장하지 못했습니다.', error);
      }
    }

    playerIdRef.current = stored;
    setPlayerId(stored);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    try {
      const stored = window.localStorage.getItem(STORAGE_KEY);
      const parsed = Number.parseInt(stored ?? '', 10);
      const value = Number.isFinite(parsed) ? Math.max(parsed, 0) : 0;
      bestStageRef.current = value;
      setBestStage(value);
    } catch (error) {
      console.warn('최고 단계 정보를 불러오지 못했습니다.', error);
    }
  }, []);

  useEffect(() => {
    if (!playerId) {
      return;
    }
    loadLeaderboard();
  }, [playerId, loadLeaderboard]);

  useEffect(() => {
    const deckEl = deckRef.current;
    const restartBtn = restartButtonRef.current;
    const templateEl = templateRef.current;
    if (!deckEl || !restartBtn || !templateEl) {
      return;
    }

    let isLocked = true;

    const updateStageDisplay = (value: number) => {
      currentStageRef.current = value;
      setCurrentStage(value);
    };

    const ensureBestDisplay = () => {
      setBestStage(bestStageRef.current);
    };

    const recordBestStage = (stage: number) => {
      if (stage > bestStageRef.current) {
        bestStageRef.current = stage;
        setBestStage(stage);
        persistBestStage(stage);
        submitScore(stage).catch((error) => {
          console.error('Unhandled error while submitting best stage', error);
        });
      } else {
        ensureBestDisplay();
      }
    };

    const enableCards = () => {
      deckEl.querySelectorAll<HTMLButtonElement>('.card').forEach((card) => {
        card.disabled = false;
        card.classList.remove('disabled');
        card.setAttribute('aria-label', '카드를 선택하세요');
      });
    };

    const disableCards = () => {
      deckEl.querySelectorAll<HTMLButtonElement>('.card').forEach((card) => {
        card.disabled = true;
        card.classList.add('disabled');
      });
    };

    const revealCard = (card: HTMLButtonElement, isWinner: boolean) => {
      card.classList.add('is-flipped', 'resolved');
      card.classList.toggle('winner', isWinner);
      card.classList.toggle('loser', !isWinner);
      card.setAttribute('aria-label', isWinner ? '당첨 카드' : '꽝 카드');
    };

    const revealRemaining = (selectedCard: HTMLButtonElement) => {
      deckEl.querySelectorAll<HTMLButtonElement>('.card').forEach((card) => {
        if (card === selectedCard) {
          return;
        }
        const cardIsWinner = card.dataset.role === 'winner';
        revealCard(card, cardIsWinner);
      });
    };

    const handleSelection = (selectedCard: HTMLButtonElement) => {
      isLocked = true;
      disableCards();

      const isWinner = selectedCard.dataset.role === 'winner';
      revealCard(selectedCard, isWinner);
      selectedCard.classList.add('selected');

      schedule(() => {
        revealRemaining(selectedCard);
      }, 280);

      if (isWinner) {
        const nextStage = currentStageRef.current + 1;
        recordBestStage(nextStage);
        setHint('행운입니다! 다음 단계로 이동합니다.');
        schedule(() => {
          updateStageDisplay(nextStage);
          setupStage();
        }, 1600);
      } else {
        setHint('아쉽지만 꽝입니다. 1단계부터 다시 도전하세요.');
        schedule(() => {
          updateStageDisplay(1);
          setupStage();
        }, 1800);
      }
    };

    const onCardClick = (event: Event) => {
      const card = event.currentTarget as HTMLButtonElement | null;
      if (!card || isLocked || card.classList.contains('resolved')) {
        return;
      }
      handleSelection(card);
    };

    const destroyDeck = () => {
      deckEl.querySelectorAll<HTMLButtonElement>('.card').forEach((card) => {
        card.removeEventListener('click', onCardClick);
      });
      deckEl.innerHTML = '';
    };

    const ensureTemplateContent = () => {
      if (!templateEl.content.firstElementChild) {
        templateEl.innerHTML = `
          <button type="button" class="card" aria-label="뒤집히지 않은 카드">
            <span class="card-inner">
              <span class="card-face card-face--front" aria-hidden="true">당첨!</span>
              <span class="card-face card-face--back" aria-hidden="true">?</span>
            </span>
          </button>
        `;
      }
    };

    const createDeck = () => {
      destroyDeck();
      ensureTemplateContent();
      const cardCount = currentStageRef.current + 1;
      const winnerIndex = Math.floor(Math.random() * cardCount);
      const fragment = document.createDocumentFragment();
      for (let index = 0; index < cardCount; index += 1) {
        const node = templateEl.content.firstElementChild?.cloneNode(true) as HTMLButtonElement | null;
        if (!node) {
          continue;
        }
        node.dataset.index = String(index);
        node.dataset.role = index === winnerIndex ? 'winner' : 'loser';
        const frontFace = node.querySelector<HTMLElement>('.card-face--front');
        const backFace = node.querySelector<HTMLElement>('.card-face--back');
        if (frontFace) {
          frontFace.textContent = index === winnerIndex ? '당첨!' : '꽝';
        }
        if (backFace) {
          backFace.textContent = '?';
        }
        node.style.setProperty('--order', String(index));
        node.disabled = true;
        node.classList.add('disabled');
        node.setAttribute('aria-label', '뒤집히지 않은 카드');
        node.addEventListener('click', onCardClick);
        fragment.appendChild(node);
      }
      deckEl.appendChild(fragment);
    };

    function setupStage() {
      clearTimers();
      isLocked = true;
      deckEl.classList.remove('dealing', 'shuffling');
      createDeck();
      ensureBestDisplay();

      const cardCount = currentStageRef.current + 1;
      setHint(`카드를 섞고 있습니다... (${cardCount}장 중 1장)`);

      // Force reflow so that CSS animations restart
      void deckEl.offsetWidth;
      deckEl.classList.add('dealing');

      const totalDeal = DEAL_BASE_MS + cardCount * DEAL_PER_CARD_MS;

      schedule(() => {
        deckEl.classList.remove('dealing');
        deckEl.classList.add('shuffling');
        setHint(`카드를 섞는 중... (${cardCount}장 중 1장)`);
      }, totalDeal);

      schedule(() => {
        deckEl.classList.remove('shuffling');
        enableCards();
        isLocked = false;
        setHint(`카드를 선택해 당첨을 찾으세요! (${cardCount}장 중 1장)`);
      }, totalDeal + EXTRA_SHUFFLE_DELAY_MS);
    }

    const handleRestart = () => {
      setHint('게임을 다시 시작합니다...');
      clearTimers();
      updateStageDisplay(1);
      setupStage();
    };

    updateStageDisplay(currentStageRef.current);
    ensureBestDisplay();
    setupStage();

    restartBtn.addEventListener('click', handleRestart);

    return () => {
      clearTimers();
      restartBtn.removeEventListener('click', handleRestart);
      deckEl.querySelectorAll<HTMLButtonElement>('.card').forEach((card) => {
        card.removeEventListener('click', onCardClick);
      });
    };
  }, [clearTimers, persistBestStage, schedule, submitScore]);

  useEffect(() => {
    loadLeaderboard();

    const channel = supabase
      .channel('public:scores:changes')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'scores' },
        () => {
          loadLeaderboard();
        }
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          console.info('Subscribed to scores realtime updates');
        }
      });

    return () => {
      supabase.removeChannel(channel);
    };
  }, [loadLeaderboard]);

  useEffect(() => {
    return () => {
      clearTimers();
    };
  }, [clearTimers]);

  const statusClassName = [
    'status-message',
    statusKind === 'error' ? 'status-message--error' : '',
    statusKind === 'success' ? 'status-message--success' : ''
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <>
      <Head>
        <title>행운의 카드 리더보드</title>
        <meta name="description" content="Supabase와 Next.js로 만든 카드 게임 + 리더보드 데모" />
      </Head>
      <main className="page">
        <div className="layout">
          <section className="app">
            <header className="app-header">
              <h1>행운의 카드 도전</h1>
              <p>카드를 뒤집어 당첨을 찾으세요! 맞추면 카드 수가 늘어나며 다음 단계로 진행됩니다.</p>
            </header>

            <section className="status-board" aria-live="polite">
              <div className="status-item">
                <span>현재 단계</span>
                <strong>{currentStage}</strong>
              </div>
              <div className="status-item">
                <span>최고 단계</span>
                <strong>{bestStage}</strong>
              </div>
              <button id="restart-btn" type="button" ref={restartButtonRef}>
                처음부터
              </button>
            </section>

            <section className="play-area">
              <div ref={deckRef} className="card-deck" aria-label="선택 가능한 카드 영역" />
            </section>

            <p className="hint" aria-live="polite">
              {hint}
            </p>
          </section>

          <aside className="leaderboard-panel">
            <h2>Top 3 리더보드</h2>
            <p className={statusClassName} role="status" aria-live="polite">
              {statusMessage}
            </p>
            <p
              className={`player-rank ${playerRankText ? '' : 'player-rank--empty'}`}
              aria-live="polite"
            >
              {playerRankText || '아직 기록이 없습니다. 게임을 플레이해 보세요!'}
            </p>
            {leaderboard.length === 0 ? (
              <p className="leaderboard-empty">
                아직 점수가 없습니다. 게임을 플레이하고 첫 기록을 남겨보세요!
              </p>
            ) : (
              <ol className="leaderboard-list">
                {leaderboard.map((entry) => {
                  const isCurrentPlayer = entry.player === playerIdRef.current;
                  const rankLabel =
                    entry.tieCount > 1
                      ? `공동 ${entry.rank}위 (${entry.tieCount}명)`
                      : `${entry.rank}위`;
                  const playerLabel = formatPlayerLabel(entry.player, isCurrentPlayer);

                  return (
                    <li
                      key={`${entry.player}-${entry.rank}`}
                      className={`leaderboard-entry${isCurrentPlayer ? ' leaderboard-entry--me' : ''}`}
                    >
                      <span className="rank-badge">{rankLabel}</span>
                      <span className="score-player">{playerLabel}</span>
                      <span className="score-value">{entry.best_value}</span>
                    <time
                      className="score-time"
                      dateTime={entry.best_at ?? undefined}
                      aria-label="기록 갱신 시각"
                    >
                      {entry.best_at ? new Date(entry.best_at).toLocaleString() : '-'}
                    </time>
                    </li>
                  );
                })}
              </ol>
            )}
          </aside>
        </div>
      </main>

      <template ref={templateRef} />
    </>
  );
}

function createClientId(): string {
  const cryptoObj = typeof globalThis !== 'undefined' ? (globalThis.crypto ?? undefined) : undefined;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID();
  }
  return Math.random().toString(36).slice(2, 12);
}

function formatPlayerLabel(playerId: string, isCurrent: boolean): string {
  if (isCurrent) {
    return '나';
  }
  if (!playerId) {
    return '익명 플레이어';
  }
  if (playerId.length <= 8) {
    return `플레이어 ${playerId}`;
  }
  return `플레이어 ${playerId.slice(0, 4)}…${playerId.slice(-4)}`;
}
