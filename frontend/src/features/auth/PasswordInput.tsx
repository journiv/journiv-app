import { useLingui } from "@lingui/react/macro";
import { EyeIcon, EyeOffIcon } from "lucide-react";
import { type ComponentProps, useEffect, useRef, useState } from "react";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "../../components/ui/input-group";

/** A password field with a button that shows what was typed. */
export function PasswordInput(
  props: Omit<ComponentProps<typeof InputGroupInput>, "type" | "ref">,
) {
  const { t } = useLingui();
  const input = useRef<HTMLInputElement>(null);
  const [shown, setShown] = useState(false);

  // Browsers and phones offer to save a password only from a password field.
  useEffect(() => {
    const form = input.current?.form;
    const hide = () => setShown(false);
    form?.addEventListener("submit", hide);
    return () => form?.removeEventListener("submit", hide);
  }, []);

  return (
    <InputGroup>
      <InputGroupInput
        {...props}
        ref={input}
        type={shown ? "text" : "password"}
        // For while it is shown: nothing may correct a password, or send it to
        // a spelling service.
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
      />
      <InputGroupAddon align="inline-end">
        <InputGroupButton
          className="jv-auth__reveal"
          size="icon-sm"
          aria-label={t`Show password`}
          aria-pressed={shown}
          aria-controls={props.id}
          // The field keeps the focus, and the phone its keyboard.
          onPointerDown={(event) => event.preventDefault()}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setShown((current) => !current)}
        >
          {shown ? <EyeOffIcon /> : <EyeIcon />}
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}
