import { Button } from "../design-system/kit";
import { RetryResponseButton } from "./RetryResponseButton";
import { ErrorDiagnosticsActions } from "./ErrorDiagnosticsActions";

interface FailedResponseRecoveryProps {
  title?: string;
  recovery?: string;
  onRetry?: () => void | Promise<void>;
  accountAction?: { label: string; run: () => void };
  onModelSelect?: () => void;
  preferModel?: boolean;
  diagnosticsSummary?: string;
}

export function FailedResponseRecovery({ title = "This response did not finish", recovery, onRetry, accountAction, onModelSelect, preferModel, diagnosticsSummary }: FailedResponseRecoveryProps) {
  const modelFirst = onModelSelect && (preferModel || !onRetry);
  return <section data-chat-recovery="" role="alert" className="turn-failure">
    <strong>{title}</strong>
    <p>{recovery || (onRetry ? "Retry the same prompt without rewriting it." : "This request could not finish. Please try again.")}</p>
    <div className="turn-failure__actions">
      {accountAction && <Button size="sm" variant="primary" onClick={accountAction.run}>{accountAction.label}</Button>}
      {onModelSelect && !modelFirst && <Button size="sm" onClick={onModelSelect}>Choose model</Button>}
      {onRetry && <RetryResponseButton onRetry={onRetry} variant={modelFirst ? "quiet" : "primary"} />}
      {modelFirst && <Button size="sm" variant="primary" onClick={onModelSelect}>Choose model</Button>}
    </div>
    {diagnosticsSummary && <ErrorDiagnosticsActions summary={diagnosticsSummary} />}
  </section>;
}
