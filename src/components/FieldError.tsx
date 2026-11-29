type FieldErrorProps = {
  id: string;
  error?: string;
};

export function FieldError({ id, error }: FieldErrorProps) {
  if (!error) return null;

  return (
    <p id={id} role="alert" className="mt-1 text-xs text-red-700">
      {error}
    </p>
  );
}
