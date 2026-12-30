import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'jsdom',
    // A test reads styles.css: without this it comes empty.
    css: true,
    include: ['src/**/*.test.ts'],
  },
})
