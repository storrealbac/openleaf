export function nodeTest(options = {}) {
  return {
    test: {
      environment: 'node',
      include: options.include ?? ['src/**/*.test.{ts,tsx}', 'test/**/*.test.{ts,tsx,mjs}'],
      passWithNoTests: false,
    },
  };
}
