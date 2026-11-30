'use client';

import { useEffect } from 'react';
import { environmentProblem, showFatal } from '../ui/fatal';
import { watchStalledAnimations } from '../ui/settle';

let started = false;

/**
 * The whole interface is drawn into these three elements by src/ui/app.ts.
 * React only renders the empty containers and starts the app once, in the browser.
 */
export default function KevuApp() {
  useEffect(() => {
    if (started) return;
    started = true;
    watchStalledAnimations();

    const problem = environmentProblem();
    if (problem) {
      showFatal(problem.title, problem.text);
      return;
    }

    const stillEmpty = (): boolean => (document.getElementById('app')?.childElementCount ?? 0) === 0;
    const onFailure = (): void => {
      if (stillEmpty()) showFatal('kevu couldn’t start', 'Something went wrong while loading. Reload the page. If it keeps happening, check that this browser allows site storage and WebAssembly.');
    };
    window.addEventListener('error', onFailure);
    window.addEventListener('unhandledrejection', onFailure);

    void (async () => {
      try {
        const [{ createBackend }, { externalChange, startApp }] = await Promise.all([import('../core/backend'), import('../ui/app')]);
        const { backend, storage } = createBackend();
        storage.onExternalChange(() => void externalChange());
        await startApp(backend);
      } catch {
        onFailure();
      }
    })();
  }, []);

  return (
    <>
      <div id="app" />
      <div id="overlay" />
      <div className="toast" id="toast" role="status" aria-live="polite" hidden />
    </>
  );
}
