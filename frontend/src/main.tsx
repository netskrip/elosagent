import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { initializeApi } from './api';
import './styles.css';

async function start(): Promise<void> {
  try {
    // Bounded wait. The backend usually trails the dev server by about a second,
    // so pausing briefly here means the app almost always paints with a token
    // already in hand. If it takes longer, we render anyway and the bootstrap
    // loop keeps retrying underneath — the UI heals itself instead of stranding
    // the tab in a state where every request 401s until a manual reload.
    await initializeApi({ waitMs: 2500 });
  } catch (error) {
    // Render the app even if the backend is down; its existing connection/error
    // UI can explain the failure and recover once the backend is started.
    console.error('ElosAgent API bootstrap failed:', error);
  }
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode><App /></React.StrictMode>,
  );
}
void start();
