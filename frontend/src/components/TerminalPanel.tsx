import { useEffect, useRef } from 'react';
import { Socket } from 'socket.io-client';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';

interface Props {
  socket: Socket | null;
}

export default function TerminalPanel({ socket }: Props) {
  const terminalRef = useRef<HTMLDivElement>(null);
  const termInstance = useRef<Terminal | null>(null);
  const fitAddon = useRef<FitAddon | null>(null);

  useEffect(() => {
    if (!terminalRef.current) return;

    // Create terminal
    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: 'block',
      fontSize: 13,
      fontFamily: 'Consolas, "Cascadia Code", monospace',
      theme: {
        background: '#1e1e2e',
        foreground: '#e0e0f0',
        cursor: '#7c6ff0',
        selectionBackground: '#7c6ff044',
      },
      allowProposedApi: true,
    });

    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(terminalRef.current);
    fit.fit();
    term.focus();

    termInstance.current = term;
    fitAddon.current = fit;

    // Debounced fit on resize
    let resizeTimer: any;
    const handleResize = () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        try { fit.fit(); } catch { /* ignore */ }
      }, 100);
    };
    window.addEventListener('resize', handleResize);

    // ── Terminal output from server ────────────────────
    const onOutput = (data: string) => term.write(data);
    const onExit = () => {
      term.write('\r\n\x1b[31m[process exited]\x1b[0m\r\n');
    };

    if (socket) {
      socket.on('terminal:output', onOutput);
      socket.on('terminal:exit', onExit);

      // Send terminal input to server
      term.onData((data) => {
        socket.emit('terminal:input', data);
      });

      // Send resize events
      term.onResize(({ cols, rows }) => {
        socket.emit('terminal:resize', { cols, rows });
      });

      // Start terminal session
      socket.emit('terminal:start');
    }

    // ── Cleanup ─────────────────────────────────────────
    return () => {
      clearTimeout(resizeTimer);
      window.removeEventListener('resize', handleResize);
      if (socket) {
        socket.off('terminal:output', onOutput);
        socket.off('terminal:exit', onExit);
      }
      term.dispose();
    };
  }, [socket]); // only on socket connect/disconnect

  return <div className="terminal-container" ref={terminalRef} />;
}
