// Gate identity and endpoints, baked in at build time from networks/<network>.env (see vite.config.ts).
export const cfg = {
  ...__NUP__,
  appId: Number(__NUP__.appId),
  registry: Number(__NUP__.registry || 0),
  reti: Number(__NUP__.reti || 0),
}
