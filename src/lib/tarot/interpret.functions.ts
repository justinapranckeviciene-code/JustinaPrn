import { createServerFn } from "@tanstack/react-start";
import { InputSchema } from "./contracts";
export type { Reading, InterpretResult } from "./contracts";

export const interpretReading = createServerFn({ method: "POST" })
  .validator((data: unknown) => InputSchema.parse(data))
  .handler(async (): Promise<import("./contracts").InterpretResult> => ({
    ok: false,
    error: "Interpretaciją užsisakyk per TARO klausimo formą.",
    retryable: false,
  }));
