import { StrictMode, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './index.css'
import './motion.css'

// Dev-only playgrounds with real components and fake data:
//   http://localhost:<port>/?demo=motion
//   http://localhost:<port>/?demo=notifications  (&open=1 opens the panel)
//   http://localhost:<port>/?demo=drag  (tile dragging; try it with touch)
//   http://localhost:<port>/?demo=layout  (game screen layout, board scaling, toast)
//   http://localhost:<port>/?demo=movecard  (the image attached to move posts)
//   http://localhost:<port>/?demo=composer  (the reply composer and its mention pills)
//   http://localhost:<port>/?demo=prizereveal  (new prize tiles on the end screen)
//   http://localhost:<port>/?demo=prizetiles  (the prize tiles page, with a made-up history)
//   http://localhost:<port>/?demo=prizeshare  (mockups of the image posted with a prize tile)
//   http://localhost:<port>/?demo=note  (the note composer; posting is faked)
const DEMOS = {
  motion: () => import('./scripts/motion-demo'),
  notifications: () => import('./scripts/notifications-demo'),
  drag: () => import('./scripts/drag-demo'),
  layout: () => import('./scripts/layout-demo'),
  movecard: () => import('./scripts/move-card-demo'),
  composer: () => import('./scripts/composer-demo'),
  prizereveal: () => import('./scripts/prize-reveal-demo'),
  prizetiles: () => import('./scripts/prize-tiles-demo'),
  prizeshare: () => import('./scripts/prize-share-demo'),
  note: () => import('./scripts/note-demo'),
} as const

const demoName = new URLSearchParams(window.location.search).get('demo')
const Demo =
  import.meta.env.DEV && demoName && demoName in DEMOS
    ? lazy(DEMOS[demoName as keyof typeof DEMOS])
    : null

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {Demo ? (
      <Suspense fallback={null}>
        <Demo />
      </Suspense>
    ) : (
      <App />
    )}
  </StrictMode>,
)
