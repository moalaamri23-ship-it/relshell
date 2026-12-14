import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { StartupErrorBoundary } from './components/StartupError'

import { initStorage } from './safeStorage'

// Storage loads before the first render: settings and state live in IndexedDB
// behind a sync in-memory copy (safeStorage.ts). initStorage never rejects.
void initStorage().then(() => createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <StartupErrorBoundary>
      <App />
    </StartupErrorBoundary>
  </StrictMode>
))
