describe("Test environment", () => {
  test("should have AIVENUE_GLOBAL_DIR env var set to .aivenue-test", () => {
    expect(process.env.AIVENUE_GLOBAL_DIR).toBeDefined();
    expect(process.env.AIVENUE_GLOBAL_DIR)?.toMatch(/\.aivenue-test$/);
  });
});
