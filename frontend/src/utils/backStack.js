/**
 * Android's Back button. Screens that can be closed register here; Back closes
 * the newest one. With nothing open it goes back a page, and on the first page
 * it minimises the app, so a trip recording is never ended by accident.
 */
const handlers = [];

export function pushBackHandler(handler) {
  const entry = { handler };
  handlers.push(entry);
  return () => {
    const index = handlers.indexOf(entry);
    if (index !== -1) handlers.splice(index, 1);
  };
}

export function handleBack(canGoBack, { goBack, minimize }) {
  const top = handlers[handlers.length - 1];
  if (top) top.handler();
  else if (canGoBack) goBack();
  else minimize();
}
