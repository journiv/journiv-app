import { Trans, useLingui } from "@lingui/react/macro";
import { CheckIcon } from "lucide-react";
import { FieldError } from "../../../components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "../../../components/ui/input-group";

/**
 * The vault destination field: a fixed prefix standing for the folder the
 * admin mounted (never its real path, which the browser is not told) plus one
 * editable relative segment.
 * Bounded by the ~480px field measure (DESIGN.md); feature-local until a
 * second sync target type needs the same control.
 */
export function RootedPathField({
  id,
  value,
  onChange,
  onBlur,
  disabled,
  error,
  touched,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  disabled?: boolean;
  error?: string;
  touched?: boolean;
}) {
  const { t } = useLingui();
  const invalid = Boolean(touched && error);
  return (
    <div className="jv-rooted-path-field">
      <InputGroup>
        <InputGroupAddon>
          <InputGroupText>
            <Trans>Sync folder /</Trans>
          </InputGroupText>
        </InputGroupAddon>
        <InputGroupInput
          id={id}
          value={value}
          disabled={disabled}
          aria-invalid={invalid}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
          placeholder={t`ObsidianVault/Journiv`}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
        />
      </InputGroup>
      {invalid ? (
        <FieldError>{error}</FieldError>
      ) : value.trim() && !error ? (
        <p className="jv-rooted-path-field__ok">
          <CheckIcon aria-hidden="true" size={14} />
          <Trans>Inside the allowed folder</Trans>
        </p>
      ) : null}
    </div>
  );
}
