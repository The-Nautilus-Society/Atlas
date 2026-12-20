// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent, act } from '@testing-library/react'

import UpdateModal from '../src/components/downloads/UpdateModal.jsx'

// #498: resolving a mirror can sit on a gate window for minutes. X, Escape and
// a backdrop click still close the dialog meanwhile, and closing does not
// cancel the resolve in the main process. When the gate cleared, the old
// choose() queued the download the user had walked away from and called
// onQueued -- in Update all mode that advanced a run the user had stopped.

const link = (host) => ({
  url: `https://${host}/f/abc`, host, group: 'Full Archive', platform: 'Win', section: '',
  label: 'Download', masked: true, compressed: false, platforms: [],
})

const game = { title: 'Summertime Saga', f95_id: '1', latestVersion: 'v1' }

afterEach(() => { cleanup(); delete window.electronAPI })

describe('UpdateModal mirror resolve after close (#498)', () => {
  it('does not queue a download whose resolve finishes after the dialog closed', async () => {
    let finishResolve = () => {}
    window.electronAPI = {
      updateLinksGet: vi.fn().mockResolvedValue({ ok: true, threadId: '1', links: [link('pixeldrain.com')] }),
      downloadsResolveMasked: vi.fn(() => new Promise((resolve) => { finishResolve = resolve })),
      downloadsEnqueue: vi.fn().mockResolvedValue({ success: true, item: {} }),
      openExternalUrl: vi.fn(),
    }
    const onQueued = vi.fn()
    const { rerender } = render(<UpdateModal game={game} open onClose={() => {}} onQueued={onQueued} />)
    await waitFor(() => expect(screen.getByText('pixeldrain.com')).toBeTruthy())

    fireEvent.click(screen.getByText('pixeldrain.com'))
    await waitFor(() => expect(window.electronAPI.downloadsResolveMasked).toHaveBeenCalled())

    rerender(<UpdateModal game={game} open={false} onClose={() => {}} onQueued={onQueued} />)
    await act(async () => {
      finishResolve({ ok: true, url: 'https://pixeldrain.com/api/file/x', host: 'pixeldrain.com' })
    })

    expect(window.electronAPI.downloadsEnqueue).not.toHaveBeenCalled()
    expect(onQueued).not.toHaveBeenCalled()
  })

  it('still queues when the dialog stays open', async () => {
    window.electronAPI = {
      updateLinksGet: vi.fn().mockResolvedValue({ ok: true, threadId: '1', links: [link('pixeldrain.com')] }),
      downloadsResolveMasked: vi.fn().mockResolvedValue({ ok: true, url: 'https://pixeldrain.com/api/file/x', host: 'pixeldrain.com' }),
      downloadsEnqueue: vi.fn().mockResolvedValue({ success: true, item: {} }),
      openExternalUrl: vi.fn(),
    }
    const onQueued = vi.fn()
    render(<UpdateModal game={game} open onClose={() => {}} onQueued={onQueued} />)
    await waitFor(() => expect(screen.getByText('pixeldrain.com')).toBeTruthy())
    fireEvent.click(screen.getByText('pixeldrain.com'))
    await waitFor(() => expect(onQueued).toHaveBeenCalled())
  })
})
