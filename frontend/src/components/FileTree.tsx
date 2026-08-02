import { useState } from 'react';
import { useT } from '../i18n';

interface FileNode {
  name: string;
  path: string;
  type: 'file' | 'directory';
  children?: FileNode[];
}

interface Props {
  nodes: FileNode[];
  depth?: number;
  onFileSelect?: (path: string) => void;
  selectedFile?: string | null;
}

export default function FileTree({ nodes, depth = 0, onFileSelect, selectedFile }: Props) {
  const t = useT();
  if (nodes.length === 0) {
    return <div className="filetree-empty">{depth === 0 ? t('tree.empty') : t('tree.emptyDir')}</div>;
  }

  const inner = nodes.map((node) => (
    <FileTreeNode
      key={node.path}
      node={node}
      depth={depth}
      onFileSelect={onFileSelect}
      selectedFile={selectedFile}
    />
  ));

  // Only the outermost list carries the tree role; nested levels are groups.
  return depth === 0
    ? <div className="filetree" role="tree" aria-label={t('panel.explorer')}>{inner}</div>
    : <div className="filetree" role="group">{inner}</div>;
}

function FileTreeNode({ node, depth, onFileSelect, selectedFile }: {
  node: FileNode;
  depth: number;
  onFileSelect?: (path: string) => void;
  selectedFile?: string | null;
}) {
  const [expanded, setExpanded] = useState(false); // all collapsed by default
  const isDir = node.type === 'directory';
  const isSelected = node.path === selectedFile;

  const handleClick = () => {
    if (isDir) {
      setExpanded(v => !v);
    } else {
      onFileSelect?.(node.path);
    }
  };

  // Icon based on the file extension
  const fileIcon = getFileIcon(node.name);

  return (
    <div className="filetree-node-container">
      {/* A real <button> so it's tabbable and gets the global focus ring. */}
      <button
        type="button"
        role="treeitem"
        aria-selected={isSelected}
        aria-expanded={isDir ? expanded : undefined}
        className={`filetree-item ${isDir ? 'directory' : 'file'} ${isSelected ? 'selected' : ''}`}
        style={{ paddingLeft: 12 + depth * 16 }}
        onClick={handleClick}
        title={node.path}
      >
        {isDir && (
          <span className="filetree-chevron" aria-hidden="true">{expanded ? '▾' : '▸'}</span>
        )}
        {!isDir && <span className="filetree-chevron filetree-chevron-spacer" aria-hidden="true" />}
        <span className="filetree-icon" aria-hidden="true">{isDir ? (expanded ? '📂' : '📁') : fileIcon}</span>
        <span className={`filetree-name ${isDir ? 'filetree-dirname' : ''}`}>{node.name}</span>
      </button>

      {isDir && expanded && node.children && (
        <FileTree
          nodes={node.children}
          depth={depth + 1}
          onFileSelect={onFileSelect}
          selectedFile={selectedFile}
        />
      )}
    </div>
  );
}

function getFileIcon(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'ts': case 'tsx': return '🔷';
    case 'js': case 'jsx': return '🟨';
    case 'py': return '🐍';
    case 'css': case 'scss': case 'less': return '🎨';
    case 'html': return '🌐';
    case 'json': return '📋';
    case 'md': return '📝';
    case 'yaml': case 'yml': return '⚙️';
    case 'toml': return '⚙️';
    case 'sh': case 'bash': case 'zsh': return '💻';
    case 'sql': return '🗄️';
    case 'gitignore': return '🗃️';
    case 'env': case 'env.example': return '🔒';
    case 'svg': return '🖼️';
    default: return '📄';
  }
}
