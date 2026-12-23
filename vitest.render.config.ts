import { defineConfig } from 'vitest/config';

// 用 node-canvas + jsdom 跑真正的 Phaser 畫面，輸出截圖到 tests/render/out/（開發檢查用）。
export default defineConfig({
  resolve: { alias: { phaser: 'phaser/dist/phaser.js' } },
  test: {
    include: ['tests/render/**/*.test.ts'],
    setupFiles: ['tests/render/setup.ts'],
    environment: 'jsdom',
    environmentOptions: { jsdom: { resources: 'usable', pretendToBeVisual: true } },
    testTimeout: 60000,
  },
});
