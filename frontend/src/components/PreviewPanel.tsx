import { useState } from 'react';

export default function PreviewPanel() {
  const [url, setUrl] = useState('http://localhost:3000');
  const [currentUrl, setCurrentUrl] = useState('');
  const [key, setKey] = useState(0);

  const handleGo = () => {
    setCurrentUrl(url);
    setKey(k => k + 1); // force iframe reload
  };

  const handleRefresh = () => setKey(k => k + 1);

  return (
    <div className="preview-panel">
      <div className="preview-toolbar">
        <input
          className="preview-url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && handleGo()}
          placeholder="http://localhost:3000"
        />
        <button className="btn btn-sm" onClick={handleGo}>Go</button>
        {currentUrl && <button className="btn btn-sm btn-ghost" onClick={handleRefresh}>↻</button>}
      </div>
      <div className="preview-body">
        {currentUrl ? (
          <iframe
            key={key}
            className="preview-iframe"
            src={currentUrl}
            title="preview"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          />
        ) : (
          <div className="preview-empty">
            <p>Enter a URL and click Go to preview your app</p>
            <p className="preview-hint">Tip: start your dev server first (e.g. npm run dev)</p>
          </div>
        )}
      </div>
    </div>
  );
}
