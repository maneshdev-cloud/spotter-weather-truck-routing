import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { applyDesignTokens } from './tokens';
import App from './App.tsx';
import './styles.css';

applyDesignTokens();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
