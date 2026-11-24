import { documentLimits } from "@/lib/documents/limits";
import { connection } from "next/server";
import Organizer from "@/components/assistant/Organizer";
import { dateInZone, defaultTimeZone } from "@/lib/dates/calendar-date";

export default async function Home() {
  await connection();
  const timeZone = process.env.APP_TIMEZONE || defaultTimeZone;
  let today: string;
  try {
    today = dateInZone(new Date(), timeZone);
  } catch {
    today = dateInZone(new Date(), defaultTimeZone);
  }
  return <Organizer today={today} documentMaxBytes={documentLimits().bytes} />;
}
