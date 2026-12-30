import { describe, expect, it } from 'vitest'
import { parseThreadDownloads } from '../electron/downloads/xenforoThreadParser.js'

const page = body => '<html data-logged-in="true" data-content-key="thread-123"><div class="bbWrapper">' + body + '</div><div class="bbWrapper">Reply</div></html>'
const spoiler = (title, body) => '<button class="bbCodeSpoiler-button"><span class="bbCodeSpoiler-button-title">' + title + '</span></button><div class="bbCodeSpoiler-content">' + body + '</div>'

describe('F95 thread changelog', () => {
  it('only extracts the first post changes, not overview, downloads or script content', () => {
    const html = page('<b>Overview:</b><br>A summary<br><b>Changelog:</b><br>v2<br><script>bad()</script><ul><li>Fixed save files</li></ul><b>Downloads:</b><br>Mirrors')
    expect(parseThreadDownloads(html).changelog).toBe('v2\n\n• Fixed save files')
  })
  it('bounds named history spoilers, preserves version labels and excludes subsequent sections', () => {
    const html = page(spoiler('Changelog v2', '<b>Fixed menu</b><br>' + spoiler('v1', 'Added menu')) + spoiler('Screenshots', 'Other section'))
    expect(parseThreadDownloads(html).changelog).toBe('v2\nFixed menu\n\nv1\nAdded menu')
  })
  it('does not treat an unrelated spoiler as a changelog or fetch another site', () => {
    const html = page(spoiler('Overview', 'Description'))
    expect(parseThreadDownloads(html).changelog).toBe('')
    expect(parseThreadDownloads(page('<b>Changelog:</b><br>Fix'), 'lewdcorner').changelog).toBe('')
  })
})
