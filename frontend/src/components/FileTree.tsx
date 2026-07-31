import { useState } from 'react';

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
  if (nodes.length === 0) {
    return <div className="filetree-empty">Open a workspace to see files</div>;
  }

  return (
    <div className="filetree">
      {nodes.map((node) => (
        <FileTreeNode
          key={node.path}
          node={node}
          depth={depth}
          onFileSelect={onFileSelect}
          selectedFile={selectedFile}
        />
      ))}
    </div>
  );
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

  // Ikon berdasarkan ekstensi file
  const fileIcon = getFileIcon(node.name);

  return (
    <div className="filetree-node-container">
      <div
        className={`filetree-item ${isDir ? 'directory' : 'file'} ${isSelected ? 'selected' : ''}`}
        style={{ paddingLeft: 12 + depth * 16 }}
        onClick={handleClick}
        title={node.path}
      >
        {isDir && (
          <span className="filetree-chevron">{expanded ? '▾' : '▸'}</span>
        )}
        {!isDir && <span className="filetree-chevron filetree-chevron-spacer" />}
        <span className="filetree-icon">{isDir ? (expanded ? '📂' : '📁') : fileIcon}</span>
        <span className={`filetree-name ${isDir ? 'filetree-dirname' : ''}`}>{node.name}</span>
      </div>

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
