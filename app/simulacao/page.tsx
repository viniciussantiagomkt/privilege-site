import type { Metadata } from "next";
import { HousingPresentation } from "@/components/HousingPresentation";
export const metadata: Metadata = {
  title: "Estimativa habitacional",
  robots: { index: false, follow: false, noarchive: true, nosnippet: true },
};
export default function Page() { return <HousingPresentation />; }
