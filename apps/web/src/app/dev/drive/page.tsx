import { notFound } from "next/navigation";

import { DriveLab } from "@/components/drive-lab";

// Etap G1: PoC Dysku Google (`docs/DOKUMENTY_GOOGLE_DRIVE.md` §6). Tylko w trybie deweloperskim.
export default function DriveLabPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <DriveLab />;
}
