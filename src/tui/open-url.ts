// In the browser he uses: the system knows which one.
export async function openUrl(url: string): Promise<boolean> {
  try {
    return (await Bun.spawn({ cmd: ["open", url], stdout: "ignore", stderr: "ignore" }).exited) === 0;
  } catch {
    return false;
  }
}
