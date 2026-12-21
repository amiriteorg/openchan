import { useState } from 'react';
import { Check, Copy } from 'lucide-react';

/** openchan inside an AI assistant: its MCP address, and what it can do there. */
export function Connect() {
  const url = 'https://openchan.app/mcp';
  return (
    <div className="connect">
      <h1 className="title">Connect an AI assistant</h1>
      <p className="sub">openchan is an MCP server. Any assistant that takes one can search it, look at what it finds and make things here. No account or key.</p>
      <h2 className="h2">Address</h2>
      <CopyLine text={url} />
      <h2 className="h2">Claude</h2>
      <p className="dim">Settings → Connectors → Add custom connector, and paste the address. In Claude Code:</p>
      <CopyLine text={`claude mcp add --transport http openchan ${url}`} />
      <h2 className="h2">Cursor, VS Code and others</h2>
      <CopyLine text={JSON.stringify({ mcpServers: { openchan: { url } } })} />
      <h2 className="h2">What it can do</h2>
      <ul className="connect-list">
        <li>Search pictures by words, colour, shape, source and size, and find more like the ones it liked</li>
        <li>Look at a picture or an app’s screen itself</li>
        <li>Study how apps and sites are designed</li>
        <li>Read the boards (it can’t post: those are for people)</li>
        <li>Lay out a moodboard on a canvas, or make a pen, and give you the link</li>
      </ul>
      <p className="dim">Try: “Find ten brutalist posters with a lot of red, and put the best six on a moodboard.”</p>
    </div>
  );
}

function CopyLine({ text }: { text: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button className="copy-line" onClick={() => void navigator.clipboard.writeText(text).then(() => (setOk(true), setTimeout(() => setOk(false), 1200)))} aria-label={`Copy ${text}`}>
      <code>{text}</code>
      {ok ? <Check size={16} /> : <Copy size={16} />}
    </button>
  );
}
