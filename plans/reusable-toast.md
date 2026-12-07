# Reusable status toast

- [x] Add a CC-owned Toast component with semantic success/error/warning colors,
      top-right placement, accessible live status, and an X dismiss button.
- [x] Keep full opacity for 3 seconds, fade over 2 seconds, then dismiss.
      Hover or keyboard focus restores opacity and pauses expiry; leaving
      restarts the full 5-second timer. Clean up timers on unmount.
- [x] Replace both duplicate confirmation alerts with success Toasts.
- [x] Test timing, hover/focus reset, manual dismissal and color variants;
      run lint --fix, tests, typecheck, design audit and build.
      No dependency, persistence, migration or workspace .gitignore changes.

Usage: import Toast from its named export in @/components/ui/toast, supply
variant="success" | "warning" | "error", children, and onDismiss to clear the
owning page's notification state. Mount a new toast for each notification.
The duplicate flows use the existing mutation success/reset lifecycle.

Verification: 141 component/page tests passed, including 10 toast tests.
ESLint --fix, frontend TypeScript build, design audit (27 tests), and production
frontend build passed. Updated assets are served by the running local app;
refresh the page to load them. No commits made.
