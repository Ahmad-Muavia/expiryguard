import React, { lazy, Suspense } from 'react';
import ReactDOM from 'react-dom/client';
import { openSession } from './platform/api.js';
import { removeOldSamples } from './services/storageService.js';
import './index.css';

// With a server (npm run dev / npm start) this is the platform with accounts and SQL Server.
// Without one it is the browser-only version for one person.
const Platform = lazy(() => import('./platform/PlatformApp.jsx'));
const BrowserOnly = lazy(() => import('./App.jsx'));

openSession().then((session) => {
  if (!session) removeOldSamples();
  ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <Suspense fallback={null}>{session ? <Platform initial={session} /> : <BrowserOnly />}</Suspense>
    </React.StrictMode>
  );
});
