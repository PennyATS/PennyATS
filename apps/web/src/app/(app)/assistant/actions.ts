"use server";

import { aiErrorMessage, allowAiCall, getAiFor } from "@/lib/ai";
import { assistantPrompt } from "@/lib/ai-rules";
import { requireUser } from "@/lib/auth";

export async function askAssistant(message: string): Promise<{ answer?: string; error?: string }> {
  const user = await requireUser();
  const ai = await getAiFor("assistant");
  if (!ai) return { error: "The assistant is off. Ask an administrator to enable it in AI settings." };
  if (typeof message !== "string" || !message.trim() || message.length > 1000) {
    return { error: "Enter a question up to 1,000 characters." };
  }
  if (!allowAiCall(user.id)) return { error: "Too many AI requests. Try again in an hour." };
  try {
    const answer = await ai.complete(assistantPrompt(message.trim()));
    // The widget renders text only. Strip model-invented destinations too.
    const safe = answer.replace(/\bhttps?:\/\/[^\s<>()]+/gi, "").trim().slice(0, 3000);
    return { answer: safe || "I couldn't put together an answer. Try rephrasing your question." };
  } catch (err) {
    return { error: aiErrorMessage(err) };
  }
}
