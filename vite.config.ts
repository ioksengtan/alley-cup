import { defineConfig } from 'vite';

export default defineConfig({
  // 相對路徑，讓 dist/ 可放在任何靜態主機或預覽頁的子路徑下。
  base: './',
  build: {
    outDir: 'dist',
    chunkSizeWarningLimit: 2000,
  },
  test: {
    include: ['tests/unit/**/*.test.ts'],
  },
} as never);
