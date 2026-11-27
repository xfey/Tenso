import type { ComponentPropsWithoutRef } from "react";
import { NotepadText } from "lucide-react";

export type ScratchpadIconProps = ComponentPropsWithoutRef<typeof NotepadText>;

export function ScratchpadIcon(props: ScratchpadIconProps) {
  return <NotepadText {...props} />;
}
