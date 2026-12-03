## Unreleased

- Publish `@a2ui/sandbox` as a standalone package exposing the double-iframe sandbox proxy assets (`@a2ui/sandbox/sandbox/*`), framework-agnostic host helpers (`@a2ui/sandbox`), Lit base element (`@a2ui/sandbox/lit`), and test fake (`@a2ui/sandbox/testing`). [#4503](https://github.com/a2ui-project/a2ui/pull/4503)
- Lower `FrameSizing`'s default resize `threshold` from `5` to `1` pixel and add `border-box` border/padding thickness when sizing the frame and its parent, so small size adjustments (1–4px) apply without clipping borders or triggering a shrink feedback loop while subpixel jitter (`< 1px`) stays ignored. Pass `threshold: 5` to `FrameSizing` if the previous 5px tolerance is needed. [#4497](https://github.com/a2ui-project/a2ui/pull/4497)
