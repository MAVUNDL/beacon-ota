import * as clack from "@clack/prompts";

/** Every prompt below cancels the whole process (via clack's cancel symbol) on Ctrl+C / Esc. */
function assertNotCancelled<T>(result: T | symbol): T {
  if (clack.isCancel(result)) {
    clack.cancel("Cancelled.");
    process.exit(1);
  }
  return result;
}

export async function promptText(message: string, defaultValue?: string): Promise<string> {
  const result = await clack.text({ message, placeholder: defaultValue, defaultValue });
  return assertNotCancelled(result);
}

export async function promptPassword(message: string): Promise<string> {
  const result = await clack.password({ message });
  return assertNotCancelled(result);
}

export async function promptSelect<T extends string>(
  message: string,
  options: { value: T; label: string }[],
): Promise<T> {
  const result = await clack.select({ message, options });
  return assertNotCancelled(result as T | symbol);
}

export async function promptConfirm(message: string, initialValue = true): Promise<boolean> {
  const result = await clack.confirm({ message, initialValue });
  return assertNotCancelled(result);
}
