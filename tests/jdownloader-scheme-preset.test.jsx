// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/react'

import SettingsStep from '../src/components/importer/steps/SettingsStep.jsx'
import { JDOWNLOADER_F95_REGEX } from '../src/components/importer/folderRegex.js'

// #207: JDownloader 2 names F95 packages "Prefix - Title [Version] [Creator]",
// which no token template can express. The preset fills in a regex for it.

const mount = (props = {}) => {
  const setters = {
    setCustomFormat: vi.fn(), setUseUnstructured: vi.fn(),
    setUseCustomRegex: vi.fn(), setCustomRegex: vi.fn(),
  }
  const utils = render(
    <SettingsStep
      folder="" customFormat="{creator}/{title}/{version}" useCustomRegex={false} customRegex=""
      gameExt="exe" archiveExt="zip" includeArchives={false}
      livePreview={null} libraryFormat="{creator}/{title}/{version}"
      {...setters} {...props}
    />,
  )
  return { ...utils, setters }
}

afterEach(cleanup)

describe('JDownloader 2 scan scheme preset (#207)', () => {
  it('parses the package names from the issue', () => {
    // The scanner compiles the pattern with the "i" flag, so do the same here.
    const regex = new RegExp(JDOWNLOADER_F95_REGEX, 'i')
    const parse = (name) => ({ ...name.match(regex)?.groups })
    expect(parse("Others - Completed - Narea's New Mission [v1 0] [oneLegNinja]"))
      .toEqual({ title: "Narea's New Mission", version: 'v1 0', creator: 'oneLegNinja' })
    expect(parse('Others - Completed - Life With My Daughter [Final][Fiction7]'))
      .toEqual({ title: 'Life With My Daughter', version: 'Final', creator: 'Fiction7' })
    expect(parse('Completed - Raspberryl Castle 2 ~Fuck the Royal Church Cospiracy~ [v1 10][Odae Cemetery]'))
      .toEqual({ title: 'Raspberryl Castle 2 ~Fuck the Royal Church Cospiracy~', version: 'v1 10', creator: 'Odae Cemetery' })
    expect(parse('ren\'py - Nova Of Corruption [Public Demo][DarkestNavi]'))
      .toEqual({ title: 'Nova Of Corruption', version: 'Public Demo', creator: 'DarkestNavi' })
  })

  it('is offered in the Scan Scheme dropdown and turns on the custom regex', () => {
    const { container, setters } = mount()
    const select = container.querySelector('select')
    const option = [...select.options].find((o) => /JDownloader/i.test(o.textContent))
    expect(option).toBeTruthy()
    fireEvent.change(select, { target: { value: option.value } })
    expect(setters.setCustomFormat).toHaveBeenCalledWith('{title}')
    expect(setters.setUseCustomRegex).toHaveBeenCalledWith(true)
    expect(setters.setCustomRegex).toHaveBeenCalledWith(JDOWNLOADER_F95_REGEX)
  })

  it('shows as selected when that regex is active', () => {
    const { container } = mount({ customFormat: '{title}', useCustomRegex: true, customRegex: JDOWNLOADER_F95_REGEX })
    const select = container.querySelector('select')
    expect(select.options[select.selectedIndex].textContent).toMatch(/JDownloader/i)
  })

  it('switching back to a template preset turns the custom regex off', () => {
    const { container, setters } = mount({ customFormat: '{title}', useCustomRegex: true, customRegex: JDOWNLOADER_F95_REGEX })
    fireEvent.change(container.querySelector('select'), { target: { value: '{title}/{version}' } })
    expect(setters.setCustomFormat).toHaveBeenCalledWith('{title}/{version}')
    expect(setters.setUseCustomRegex).toHaveBeenCalledWith(false)
  })
})
