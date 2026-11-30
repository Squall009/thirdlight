/** Runs only the retired-systems fixture's maker (retired-systems-make.ts), never part of the suite. */
export default {
  test: {
    include: ['tests/fixtures/retired-systems-make.ts'],
    testTimeout: 120_000,
    hookTimeout: 60_000,
    globalSetup: './tests/test-hygiene.ts',
    globalTeardown: './tests/test-hygiene.ts',
    env: { THIRDLIGHT_CHECK_OP_RECORDS: '1' },
  },
};
