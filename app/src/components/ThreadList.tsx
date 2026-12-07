import { useEffect, useState } from "react";

import type { ThreadDto } from "../api/types";

import { fetchThreads } from "../api/client";

/**
 * How long the first page may take before we say why. A warm service answers
 * in well under a second; a hosted service waking from idle can take a minute.
 */
export const SLOW_LOAD_MS = 3000;

type Props = {
  onSelect: (id: string) => void;
  selectedId: string | null;
};

export function ThreadList({ onSelect, selectedId }: Props) {
  const [threads, setThreads] = useState<ThreadDto[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [slow, setSlow] = useState(false);
  /** Bumped by Retry to run the first-page load again. */
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setSlow(false);
    setError(null);
    const slowTimer = setTimeout(() => setSlow(true), SLOW_LOAD_MS);

    fetchThreads()
      .then((page) => {
        if (cancelled) {
          return;
        }
        setThreads(page.threads);
        setCursor(page.next_cursor);
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setError(String(cause));
        }
      })
      .finally(() => {
        clearTimeout(slowTimer);
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
      clearTimeout(slowTimer);
    };
  }, [attempt]);

  const loadMore = () => {
    if (!cursor) {
      return;
    }
    fetchThreads(cursor)
      .then((page) => {
        setThreads((existing) => [...existing, ...page.threads]);
        setCursor(page.next_cursor);
      })
      .catch((cause: unknown) => setError(String(cause)));
  };

  if (error) {
    return (
      <div className="p-4 text-xs text-red-600">
        Failed to load threads: {error}
        <button
          className="mt-2 block rounded border border-neutral-300 px-2 py-1 font-medium text-neutral-700 hover:bg-neutral-100"
          onClick={() => setAttempt((n) => n + 1)}
          type="button"
        >
          Retry
        </button>
      </div>
    );
  }

  if (loading) {
    return <ThreadListLoading slow={slow} />;
  }

  return (
    <nav className="flex-1 overflow-y-auto py-2">
      {threads.map((thread) => (
        <button
          className={`block w-full truncate px-4 py-2 text-left text-sm hover:bg-neutral-100 ${
            thread.id === selectedId ? "bg-neutral-100 font-medium" : ""
          }`}
          key={thread.id}
          onClick={() => onSelect(thread.id)}
          title={thread.title}
          type="button"
        >
          {thread.title}
        </button>
      ))}
      {cursor && (
        <button
          className="block w-full px-4 py-2 text-left text-xs text-neutral-500 hover:bg-neutral-100"
          onClick={loadMore}
          type="button"
        >
          Load more…
        </button>
      )}
    </nav>
  );
}

/** Shown until the first page arrives; explains a long wait instead of leaving the sidebar blank. */
export function ThreadListLoading({ slow }: { slow: boolean }) {
  return (
    <div aria-live="polite" className="p-4 text-xs text-neutral-500" role="status">
      <p className="animate-pulse">Loading threads…</p>
      {slow && (
        <p className="mt-2 text-neutral-400">
          Waking up the service — this can take up to a minute after it has been idle.
        </p>
      )}
    </div>
  );
}
