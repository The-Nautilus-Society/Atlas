// @vitest-environment jsdom
import { useState } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import DetailMetadataPanel, { DetailMetadataFieldsControl, DEFAULT_DETAIL_METADATA_FIELDS, normalizeDetailMetadataFields } from '../src/components/detail/page/DetailMetadataPanel.jsx'

afterEach(cleanup)

const rows = [
  ['Total Playtime', '12h'],
  ['Developer', 'Studio'],
  ['Publisher', 'Hidden Publisher'],
  ['Release Date', '2026-01-01'],
  ['Status', 'Completed'],
  ['Engine', 'Ren’Py'],
  ['Language', 'English, Japanese'],
  ['OS', 'Windows'],
  ['Likes', '1,000'],
  ['Category', 'VN'],
]

test('default compact fields match the approved six, and Show all preserves other searchable rows', () => {
  const onSearchDetail = vi.fn()
  render(<DetailMetadataPanel metadataRows={rows} onSearchDetail={onSearchDetail} />)
  expect(screen.queryByRole('button', { name: 'Customize Details fields' })).toBeNull()
  expect(DEFAULT_DETAIL_METADATA_FIELDS).toEqual(['Total Playtime', 'Developer', 'Release Date', 'Engine', 'Language', 'OS'])
  expect(screen.getByRole('button', { name: 'Studio' })).toBeTruthy()
  expect(screen.getByText('Windows')).toBeTruthy()
  expect(screen.queryByText('Hidden Publisher')).toBeNull()
  expect(screen.queryByRole('button', { name: 'VN' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Show all 10 fields' }))
  expect(screen.getByText('Hidden Publisher')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'VN' }))
  expect(onSearchDetail).toHaveBeenCalledWith('Category', 'VN', expect.anything())
  fireEvent.click(screen.getByRole('button', { name: 'Show fewer fields' }))
  expect(screen.queryByText('Hidden Publisher')).toBeNull()
})

test('embedded chooser exposes all known fields and updates the allowlist immediately without a nested popup', () => {
  const onFieldsChange = vi.fn()
  function Harness() {
    const [fields, setFields] = useState(undefined)
    return <>
      <DetailMetadataPanel metadataRows={rows} fields={fields} />
      <DetailMetadataFieldsControl metadataRows={rows} fields={fields} onFieldsChange={next => { setFields(next); onFieldsChange(next) }} />
    </>
  }
  render(<Harness />)
  expect(screen.queryByRole('dialog')).toBeNull()
  const dialog = screen.getByRole('group', { name: 'Visible fields' })
  expect(within(dialog).getByRole('checkbox', { name: 'Translations' })).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Publisher' }))
  fireEvent.click(within(dialog).getByRole('checkbox', { name: 'OS' }))
  expect(onFieldsChange).toHaveBeenCalledTimes(2)
  expect(onFieldsChange).toHaveBeenLastCalledWith(['Total Playtime', 'Developer', 'Release Date', 'Engine', 'Language', 'Publisher'])
  expect(screen.getByText('Hidden Publisher')).toBeTruthy()
  expect(screen.queryByText('Windows')).toBeNull()
})

test('Steam categories are one optional field, preserving unique icons and search tokens', () => {
  const onSearchDetail = vi.fn()
  const { container } = render(<DetailMetadataPanel steam categories={['Single-player', 'Achievements', 'Achievements']} metadataRows={[]} fields={['Category']} onSearchDetail={onSearchDetail} />)
  expect(screen.getAllByRole('button', { name: 'Achievements' })).toHaveLength(1)
  expect(container.querySelector('.fa-trophy')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Achievements' }), { shiftKey: true })
  expect(onSearchDetail).toHaveBeenCalledWith('Category', 'Achievements', expect.objectContaining({ shiftKey: true }))
})

test('empty selection remains empty, sparse or unknown metadata stays accessible', () => {
  expect(normalizeDetailMetadataFields([])).toEqual([])
  expect(normalizeDetailMetadataFields({})).toEqual(DEFAULT_DETAIL_METADATA_FIELDS)
  expect(normalizeDetailMetadataFields(['Developer', null, 'Developer', 'Future field'])).toEqual(['Developer', 'Future field'])
  const { rerender } = render(<DetailMetadataPanel metadataRows={[]} fields={[]} />)
  expect(screen.getByText('No metadata available')).toBeTruthy()
  rerender(<DetailMetadataPanel metadataRows={[['Future field', 'Future value']]} fields={[]} />)
  expect(screen.getByText('No selected fields available')).toBeTruthy()
  expect(screen.queryByText('Future value')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Show all 1 field' }))
  expect(screen.getByText('Future value')).toBeTruthy()
})

test('embedded control retains unknown labels and restores default fields', () => {
  const onFieldsChange = vi.fn()
  render(<DetailMetadataFieldsControl metadataRows={[['Future field', 'Future value']]} fields={['Other field']} onFieldsChange={onFieldsChange} />)
  expect(screen.getByRole('checkbox', { name: 'Other field' }).checked).toBe(true)
  expect(screen.getByRole('checkbox', { name: 'Future field' }).checked).toBe(false)
  fireEvent.click(screen.getByRole('checkbox', { name: 'Future field' }))
  expect(onFieldsChange).toHaveBeenLastCalledWith(['Other field', 'Future field'])
  fireEvent.click(screen.getByRole('button', { name: 'Reset fields to defaults' }))
  expect(onFieldsChange).toHaveBeenLastCalledWith(DEFAULT_DETAIL_METADATA_FIELDS)
})

test('normal panel hides chooser; hiding the heading removes title and count while retaining Show all', () => {
  render(<DetailMetadataPanel hideHeading metadataRows={rows} />)
  expect(screen.queryByRole('heading', { name: 'Details' })).toBeNull()
  const showAll = screen.getByRole('button', { name: 'Show all fields' })
  fireEvent.click(showAll)
  expect(screen.getByText('Hidden Publisher')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Show fewer fields' }))
  expect(screen.queryByText('Hidden Publisher')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Customize Details fields' })).toBeNull()
})
