import { test, expect } from '@playwright/test';

test.describe('Notification Toast', () => {
  test('toast appears on aria.notification WebSocket event', async ({ page }) => {
    // Intercept the app's WebSocket and emulate the minimal STOMP handshake the
    // client performs (see hooks/useWebSocket.ts): CONNECT -> CONNECTED, then on
    // SUBSCRIBE push a real aria.notification MESSAGE frame. This drives the toast
    // through the true production path (useWebSocket -> shared context -> Toast),
    // instead of a window 'message' event that nothing listens to.
    await page.routeWebSocket(/\/ws\/events/, (ws) => {
      ws.onMessage((message) => {
        const frame = typeof message === 'string' ? message : message.toString();
        if (frame.startsWith('CONNECT')) {
          ws.send('CONNECTED\nversion:1.2\n\n\0');
        } else if (frame.startsWith('SUBSCRIBE')) {
          const body = JSON.stringify({
            type: 'aria.notification',
            payload: { id: 'n1', title: 'Test notification', type: 'run.completed' },
            timestamp: new Date().toISOString(),
          });
          ws.send(
            `MESSAGE\ndestination:/topic/events\nsubscription:sub-0\ncontent-type:application/json\n\n${body}\0`
          );
        }
      });
    });

    await page.goto('/');
    // Toast should appear from the real WebSocket event path
    await expect(page.locator('.toast-item')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('.toast-item')).toContainText('Test notification');
  });

  test('summary waits for manual dismissal instead of expiring', async ({ page }) => {
    await page.routeWebSocket(/\/ws\/events/, (ws) => {
      ws.onMessage((message) => {
        const frame = typeof message === 'string' ? message : message.toString();
        if (frame.startsWith('CONNECT')) {
          ws.send('CONNECTED\nversion:1.2\n\n\0');
        } else if (frame.startsWith('SUBSCRIBE')) {
          const body = JSON.stringify({
            type: 'aria.notification',
            payload: { id: 'n2', title: 'Manual dismissal', type: 'run.completed' },
            timestamp: new Date().toISOString(),
          });
          ws.send(
            `MESSAGE\ndestination:/topic/events\nsubscription:sub-0\ncontent-type:application/json\n\n${body}\0`
          );
        }
      });
    });

    await page.goto('/');
    const toast = page.locator('.toast-item');
    await expect(toast).toContainText('Manual dismissal', { timeout: 10000 });

    // UX-01: no timer — the summary is still on screen well past the old TTL.
    await page.waitForTimeout(6_000);
    await expect(toast).toBeVisible();

    await toast.getByRole('button', { name: 'Dismiss Run Completed' }).click();
    await expect(toast).toHaveCount(0);
  });
});
