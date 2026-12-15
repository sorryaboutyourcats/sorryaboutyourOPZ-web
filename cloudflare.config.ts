import { defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'sorryaboutyouropz-web',
    compatibilityDate: '2026-12-15',
    assets: {
      notFoundHandling: 'single-page-application',
    },
    observability: {
      enabled: true,
      logs: {
        enabled: true,
        headSamplingRate: 1,
      },
      traces: {
        enabled: true,
        headSamplingRate: 0.05,
      },
    },
  },
});
