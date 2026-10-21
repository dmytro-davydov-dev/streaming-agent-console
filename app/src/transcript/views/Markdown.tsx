import { memo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

const plugins = [remarkGfm];

/**
 * Raw HTML in the source stays text (react-markdown's default). Partial syntax
 * from a half-streamed message renders as whatever it parses to so far; the
 * final frame then replaces it wholesale.
 */
export const Markdown = memo(function Markdown({ content }: { content: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown
        components={{
          a: ({ children, href }) => (
            <a href={href} rel="noreferrer noopener" target="_blank">
              {children}
            </a>
          ),
          table: ({ children }) => (
            <div className="overflow-x-auto">
              <table>{children}</table>
            </div>
          ),
        }}
        remarkPlugins={plugins}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});
