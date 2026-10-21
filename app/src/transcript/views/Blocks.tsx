import { createContext, memo, useContext, useState } from "react";

import type { ActionData, ArtifactRecord, Item } from "../model";
import type { ActionItem, Block, GroupEntry } from "../selectors";

import { ArtifactView, FileCard } from "./ArtifactView";
import { Markdown } from "./Markdown";

type Context = { artifacts: Record<string, ArtifactRecord>; live: boolean };

export const TranscriptContext = createContext<Context>({ artifacts: {}, live: false });

const QA = { "data-qa": "msg-v2" } as const;

export function BlockList({ blocks }: { blocks: Block[] }) {
  return blocks.map((block) => {
    switch (block.kind) {
      case "group":
        return <ActionGroup entries={block.entries} key={block.key} />;
      case "artifact":
        return <ArtifactView artifact={block.artifact} artifactId={block.artifactId} key={block.key} qa />;
      case "item":
        return <ItemView item={block.item} key={block.key} />;
    }
  });
}

type PlainItem = Extract<Block, { kind: "item" }>["item"];

const ItemView = memo(function ItemView({ item }: { item: PlainItem }) {
  switch (item.type) {
    case "user":
      return (
        <div {...QA} className="ml-auto flex max-w-[85%] flex-col items-end gap-2">
          {item.content && (
            <div className="rounded-2xl rounded-br-sm bg-neutral-900 px-4 py-2.5 text-sm text-white [&_.markdown_a]:text-white">
              <Markdown content={item.content} />
            </div>
          )}
          {item.attachments.length > 0 && (
            <ul aria-label="Attachments" className="flex flex-wrap justify-end gap-2">
              {item.attachments.map((file) => (
                <li key={file.id}>
                  <FileCard name={file.file_name} size={file.file_size} type={file.file_type} />
                </li>
              ))}
            </ul>
          )}
        </div>
      );
    case "assistant":
      return (
        <div {...QA} className="text-sm leading-relaxed">
          <Markdown content={item.content} />
        </div>
      );
    case "thinking":
      return <ThinkingView content={item.content} settled={item.settled} />;
    case "error":
      return (
        <div {...QA} className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">
          <p className="font-medium">
            {item.problem.title}
            {item.problem.status !== undefined && <span className="ml-2 text-xs font-normal text-red-700">({item.problem.status})</span>}
          </p>
          {item.problem.detail && <p className="mt-0.5 text-xs text-red-800">{item.problem.detail}</p>}
        </div>
      );
    case "unsupported":
      return (
        <div {...QA} className="rounded-md border border-dashed border-neutral-300 px-3 py-1.5 text-xs text-neutral-500">
          Unsupported content (<code>{item.wireType}</code>) was skipped.
        </div>
      );
    case "question":
      return (
        <section {...QA} aria-label="Question from the assistant" className="rounded-lg border border-sky-200 bg-sky-50/60 px-4 py-3 text-sm">
          {item.questions.map((question, index) => (
            <div className={index > 0 ? "mt-3 border-t border-sky-100 pt-3" : ""} key={`${index}:${question.id}`}>
              {question.header && <p className="text-xs font-semibold tracking-wide text-sky-800 uppercase">{question.header}</p>}
              <p className="mt-0.5 font-medium">{question.question}</p>
              {question.options.length > 0 && (
                <ul className="mt-1.5 space-y-1">
                  {question.options.map((option) => (
                    <li className="text-neutral-700" key={option.label}>
                      <span className="font-medium">{option.label}</span>
                      {option.description && <span className="text-neutral-500"> — {option.description}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
          <p className="mt-3 text-xs text-sky-800">Reply in the message box — any answer works, the options are suggestions.</p>
        </section>
      );
    case "turn-end":
      return <TurnEnd outcome={item.outcome} reason={item.reason} />;
  }
});

function ThinkingView({ content, settled }: { content: string; settled: boolean }) {
  const { live } = useContext(TranscriptContext);
  const [open, setOpen] = useState(false);
  const active = live && !settled;
  const preview = content.replace(/\s+/g, " ").trim();
  return (
    <div {...QA} className="text-sm text-neutral-500">
      <button
        aria-expanded={open}
        className="flex max-w-full items-start gap-2 text-left hover:text-neutral-800"
        onClick={() => setOpen(!open)}
        type="button"
      >
        <Chevron open={open} />
        <span className={`shrink-0 font-medium ${active ? "animate-pulse" : ""}`}>{active ? "Thinking…" : "Reasoning"}</span>
        {!open && preview && <span className="truncate text-xs text-neutral-400">{preview}</span>}
      </button>
      {open && (
        <div className="mt-1 border-l-2 border-neutral-200 pl-4 text-[13px]">
          <Markdown content={content} />
        </div>
      )}
    </div>
  );
}

function ActionGroup({ entries }: { entries: GroupEntry[] }) {
  const actions = entries.filter((entry) => entry.kind === "action").length;
  return (
    <ol aria-label={`${actions} ${actions === 1 ? "step" : "steps"}`} className="divide-y divide-neutral-100 rounded-lg border border-neutral-200 bg-white">
      {entries.map((entry) => (
        <li className="px-3 py-2" key={entry.key}>
          {entry.kind === "action" ? (
            <ActionRow item={entry.item}>{entry.children}</ActionRow>
          ) : (
            <BlockList blocks={[entry]} />
          )}
        </li>
      ))}
    </ol>
  );
}

type Status = "running" | "succeeded" | "failed" | "interrupted";

function statusOf(item: ActionItem): Status {
  if (item.action.hasSucceeded === true) {
    return "succeeded";
  }
  if (item.action.hasSucceeded === false) {
    return "failed";
  }
  return item.interrupted ? "interrupted" : "running";
}

function ActionRow({ children, item }: { children: Block[] | null; item: ActionItem }) {
  const { artifacts } = useContext(TranscriptContext);
  const { action } = item;
  const status = statusOf(item);
  // Sub-agents stay open while they work and fold once settled, until the user decides.
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const hasDetails = action.input !== undefined || action.results.length > 0 || action.artifacts.length > 0;
  const expandable = hasDetails || children !== null;
  const open = userOpen ?? (children !== null && status === "running");
  const summary = resultSummary(action, artifacts);
  const duration = durationOf(action);

  const header = (
    <>
      <StatusIcon status={status} />
      <span className="min-w-0 flex-1">
        <span className="font-medium text-neutral-800">{action.title}</span>
        <KindBadge kind={action.kind} />
        {summary && <span className="ml-2 text-xs text-neutral-500">{summary}</span>}
      </span>
      {duration && <span className="shrink-0 text-xs text-neutral-400 tabular-nums">{duration}</span>}
    </>
  );

  return (
    <div {...QA} data-status={status}>
      {expandable ? (
        <button
          aria-expanded={open}
          className="flex w-full items-start gap-2 text-left text-sm"
          onClick={() => setUserOpen(!open)}
          type="button"
        >
          {header}
          <Chevron open={open} />
        </button>
      ) : (
        <div className="flex items-start gap-2 text-sm">{header}</div>
      )}
      {/* An agent opened automatically shows its work; its input waits for the user to ask. */}
      {open && hasDetails && (children === null || userOpen === true) && <ActionDetails action={action} />}
      {open && children !== null && (
        <div aria-label={`${action.title} — sub-agent`} className="mt-2 ml-2 space-y-2 border-l-2 border-violet-200 pl-3" role="group">
          {children.length > 0 ? (
            <BlockList blocks={children} />
          ) : (
            <p className="text-xs text-neutral-400">{status === "running" ? "Waiting for the sub-agent…" : "The sub-agent reported nothing."}</p>
          )}
        </div>
      )}
    </div>
  );
}

function ActionDetails({ action }: { action: ActionData }) {
  const { artifacts } = useContext(TranscriptContext);
  // Results point at artifacts by id; the action's own deliveries cover any it produced without a result line.
  const ids = [
    ...new Set([
      ...action.results.flatMap((result) => (result.artifactId ? [result.artifactId] : [])),
      ...action.artifacts.map((artifact) => artifact.id),
    ]),
  ];
  const textResults = action.results.filter((result) => !result.artifactId && result.title);
  return (
    <div className="mt-2 ml-6 space-y-2 text-xs">
      {action.input !== undefined && action.input !== null && (
        <div>
          <p className="font-medium text-neutral-500">Input</p>
          <pre className="mt-1 max-h-48 overflow-auto rounded bg-neutral-50 px-2 py-1.5 text-[11px] whitespace-pre-wrap text-neutral-700">
            {typeof action.input === "string" ? action.input : JSON.stringify(action.input, null, 2)}
          </pre>
        </div>
      )}
      {textResults.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-4 text-neutral-600">
          {textResults.map((result, index) => (
            <li key={index}>{result.title}</li>
          ))}
        </ul>
      )}
      {ids.map((id) => (
        <ArtifactView artifact={artifacts[id] ?? null} artifactId={id} key={id} />
      ))}
    </div>
  );
}

function resultSummary(action: ActionData, artifacts: Record<string, ArtifactRecord>): string {
  return action.results
    .map((result) => {
      if (result.title) {
        return result.title;
      }
      const artifact = result.artifactId ? artifacts[result.artifactId] : undefined;
      if (artifact?.type === "file") {
        return artifact.fileName;
      }
      return artifact ? artifact.type : null;
    })
    .filter(Boolean)
    .join(" · ");
}

function durationOf(action: ActionData): string | null {
  if (!action.startedAt || !action.endedAt) {
    return null;
  }
  const ms = Date.parse(action.endedAt) - Date.parse(action.startedAt);
  if (!Number.isFinite(ms) || ms < 0) {
    return null;
  }
  return ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

function KindBadge({ kind }: { kind: string }) {
  if (kind === "tool") {
    return null;
  }
  const style = kind === "agent" ? "bg-violet-100 text-violet-800" : "bg-neutral-100 text-neutral-600";
  return <span className={`ml-2 rounded px-1.5 py-0.5 text-[10px] font-medium tracking-wide uppercase ${style}`}>{kind === "agent" ? "sub-agent" : kind}</span>;
}

const STATUS_LABEL: Record<Status, string> = {
  failed: "Failed",
  interrupted: "Interrupted",
  running: "Running",
  succeeded: "Done",
};

function StatusIcon({ status }: { status: Status }) {
  const shape: Record<Status, string> = {
    failed: "bg-red-500",
    interrupted: "bg-amber-400",
    running: "animate-pulse bg-sky-500",
    succeeded: "bg-emerald-500",
  };
  return (
    <span className="mt-1.5 flex h-2 w-2 shrink-0" title={STATUS_LABEL[status]}>
      <span aria-hidden className={`h-2 w-2 rounded-full ${shape[status]}`} />
      <span className="sr-only">{STATUS_LABEL[status]}:</span>
    </span>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      aria-hidden
      className={`mt-1 h-3 w-3 shrink-0 text-neutral-400 transition-transform ${open ? "rotate-90" : ""}`}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      viewBox="0 0 12 12"
    >
      <path d="M4.5 2.5 8 6l-3.5 3.5" />
    </svg>
  );
}

const TURN_END: Record<TurnEndItem["outcome"], { text: string; style: string }> = {
  completed: { style: "text-neutral-400", text: "Turn complete" },
  failed: { style: "text-red-600", text: "Turn failed" },
  interrupted: { style: "text-amber-700", text: "Turn interrupted" },
  stopped: { style: "text-neutral-600", text: "Stopped — content above is what arrived" },
};

const REASON: Partial<Record<TurnEndItem["reason"], string>> = {
  dropped: "the connection dropped",
  eof: "the stream ended without finishing",
  stalled: "the stream went silent",
};

type TurnEndItem = Extract<Item, { type: "turn-end" }>;

function TurnEnd({ outcome, reason }: Pick<TurnEndItem, "outcome" | "reason">) {
  const { style, text } = TURN_END[outcome];
  const why = outcome === "interrupted" ? REASON[reason] : undefined;
  return (
    <div className={`flex items-center gap-3 text-xs ${style}`} role="status">
      <span className="h-px flex-1 bg-current opacity-20" />
      <span>
        {text}
        {why && ` — ${why}`}
      </span>
      <span className="h-px flex-1 bg-current opacity-20" />
    </div>
  );
}
