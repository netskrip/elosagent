import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { initializeApi } from './api';
import './styles.css';

async function start(): Promise<void> {
  try {
    await initializeApi();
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
