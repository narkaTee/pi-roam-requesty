import { editor, obj } from "@earendil-works/pi-roam/v1";
import { AttemptId } from "@earendil-works/pi-roam/v1/auth";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { requestyPlugin } from "./plugin.ts";

/** A person's Requesty API-key login, shared through its place. */
export const Requesty = requestyPlugin.thing("provider", {
  implements: ModelProvider,
  version: 1,
  make: { atLeast: editor, for: "people" },
  ticks: {},
  input: obj({ attempt: AttemptId }),
});

export const messages = requestyPlugin.messages({
  en: {
    title: "Requesty",
    apiKey: "Requesty API key",
    finishSignIn: "Finish signing in to Requesty first.",
    signedIn: "Signed in · API key",
    signInAgain: "Sign in again",
  },
});
