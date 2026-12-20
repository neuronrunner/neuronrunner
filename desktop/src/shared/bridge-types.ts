// Single source of truth for desktop bridge types lives in core/frontend so
// core/frontend can be built standalone without core/desktop while keeping
// both layers strictly in sync.
export * from "../../../frontend/src/lib/desktop-bridge-types";
