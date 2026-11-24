"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import loadingMascot from "@/icon/helio load.png";
import eyesOpen from "@/icon/helio open.png";
import eyesClosed from "@/icon/helio.png";

export type MascotState = "idle" | "processing" | "document-processing" | "success" | "error";
export type DocumentMascotActivity = Exclude<MascotState, "document-processing">;

const BLINK_DURATION_MS = 150;
const BRAND_OPEN_DURATION_MS = 1_700;
const EXPRESSION_INTERVAL_MS = {
  idle: [6_500, 11_000],
  processing: [2_600, 4_700],
} as const;

function MascotFaces({ state, closedByDefault }: { state: DocumentMascotActivity; closedByDefault: boolean }) {
  const [alternate, setAlternate] = useState(false);

  useEffect(() => {
    if (state !== "idle" && state !== "processing") return;
    const [min, max] = EXPRESSION_INTERVAL_MS[state];
    const alternateDuration = closedByDefault ? BRAND_OPEN_DURATION_MS : BLINK_DURATION_MS;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let timer: ReturnType<typeof setTimeout> | undefined;

    function scheduleExpression() {
      if (motion.matches) return;
      timer = setTimeout(() => {
        setAlternate(true);
        timer = setTimeout(() => {
          setAlternate(false);
          scheduleExpression();
        }, alternateDuration);
      }, min + Math.random() * (max - min));
    }

    function updateMotion() {
      clearTimeout(timer);
      setAlternate(false);
      scheduleExpression();
    }

    scheduleExpression();
    motion.addEventListener("change", updateMotion);
    return () => {
      clearTimeout(timer);
      motion.removeEventListener("change", updateMotion);
    };
  }, [state, closedByDefault]);

  const closed = state === "success" || closedByDefault !== alternate;
  return (
    <>
      <Image src={eyesOpen} alt="" unoptimized loading="eager" hidden={closed} />
      <Image src={eyesClosed} alt="" unoptimized loading="eager" hidden={!closed} />
    </>
  );
}

export default function HelioMascot({ state, size }: { state: MascotState; size: "brand" | "assistant" }) {
  return (
    <span className={`helio-mascot helio-mascot--${size}`} data-state={state} aria-hidden="true">
      {state === "document-processing" ? (
        <Image src={loadingMascot} alt="" unoptimized loading="eager" />
      ) : (
        <MascotFaces key={state} state={state} closedByDefault={size === "brand"} />
      )}
    </span>
  );
}
