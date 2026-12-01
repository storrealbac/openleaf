/** Resolves when `run` settles, or after `ms`. */
export function settledWithin(run: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    const settled = () => {
      clearTimeout(timer);
      resolve();
    };
    run.then(settled, settled);
  });
}
