import { redirect } from "next/navigation";

import { demoEnabled } from "@/lib/demo";

export default function LoginPage() {
  if (demoEnabled()) redirect("/demo");
  return (
    <div className="max-w-xl space-y-3">
      <h1 className="text-2xl font-semibold">Sign in</h1>
      <p className="text-[var(--muted)]">
        Sign-in with Microsoft Entra is not set up yet. On a laptop, set <code>LOGBOG_DEV_LOGIN=1</code> in{" "}
        <code>.env.local</code> and use the dev sign-in.
      </p>
    </div>
  );
}
