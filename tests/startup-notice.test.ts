import { describe, expect, it } from "vitest";
import { startupNoticeText } from "../src/main/tray-labels";
import { StartupNotice } from "../src/main/startup-notice";

describe("StartupNotice", () => {
  it("says nothing for a normal (visible) start", () => {
    const notice = new StartupNotice({ quietStart: false, autoConnect: true });
    expect(notice.initial()).toBeNull();
    expect(notice.onState("connecting")).toBeNull();
    expect(notice.onState("connected")).toBeNull();
  });

  it("announces the first connect of a quiet autostart, once", () => {
    const notice = new StartupNotice({ quietStart: true, autoConnect: true });
    expect(notice.initial()).toBeNull();
    expect(notice.onState("connecting")).toBeNull();
    expect(notice.onState("connected")).toBe("connected");
    expect(notice.onState("idle")).toBeNull();
    expect(notice.onState("connected")).toBeNull();
  });

  it("tells a quiet autostart without auto-connect that the app is running, right away", () => {
    const notice = new StartupNotice({ quietStart: true, autoConnect: false });
    expect(notice.initial()).toBe("running");
    expect(notice.onState("connected")).toBeNull();
  });

  it("reports a failed first connect instead of staying silent", () => {
    const notice = new StartupNotice({ quietStart: true, autoConnect: true });
    expect(notice.onState("error")).toBe("connect-failed");
    expect(notice.onState("connected")).toBeNull();
  });

  it("drops the notice once the user opened the window", () => {
    const notice = new StartupNotice({ quietStart: true, autoConnect: true });
    notice.cancel();
    expect(notice.onState("connected")).toBeNull();
  });

  it("has Turkish and English text for every notice", () => {
    for (const language of ["tr", "en"] as const) {
      for (const kind of ["connected", "running", "connect-failed"] as const) {
        const text = startupNoticeText(language, kind);
        expect(text.title).toContain("Cinderhash Network");
        expect(text.content.length).toBeGreaterThan(10);
      }
    }
    expect(startupNoticeText("en", "connected").title).toBe("Cinderhash Network is connected");
    expect(startupNoticeText("tr", "connected").title).toBe("Cinderhash Network bağlandı");
  });
});
