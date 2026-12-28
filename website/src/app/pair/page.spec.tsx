import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import PairPage from "./page";

describe("/pair — the desktop app's Add phone QR, scanned with the Camera app", () => {
  it("says to scan it in Tim on the phone, by the welcome's QR code, and asks for nothing", () => {
    render(<PairPage />);

    expect(screen.getByRole("heading", { name: "Scan this in Tim on your phone" })).toBeInTheDocument();
    // The welcome's link under the sign-in buttons reads "QR code" (OnboardingCopy.qrCode).
    expect(document.body).toHaveTextContent("Open Tim on your phone, tap QR code, and point it at the code on your computer.");
    expect(screen.getByText("QR code").tagName).toBe("STRONG");
    // The fragment holds a one-time pairing code: nothing here may take input or show it back.
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
