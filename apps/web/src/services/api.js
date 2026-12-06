export async function api(path, options = {}) {
  const response = await fetch(`/api${path}`, {
    credentials: 'same-origin',
    ...options,
    headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers },
  });
  if (response.status === 204) return null;
  const data = await response.json();
  if (!response.ok) {
    const fieldMessage = data.fields?.find(field => field.path?.includes('informedConsent'))?.message
      || data.fields?.[0]?.message;
    const error = new Error(fieldMessage || data.error || 'Richiesta non riuscita.');
    error.status = response.status;
    error.fields = data.fields;
    throw error;
  }
  return data;
}
