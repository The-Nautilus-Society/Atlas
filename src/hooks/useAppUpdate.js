import { useState, useCallback, useEffect, useRef } from 'react'
import { appUpdateInstallLabel } from '../utils/appUpdateAction.js'
import { formatPercent, sanitizePercentText } from '../utils/formatPercent.js'

const PACKAGE_NOT_READY_CODE = 'UPDATE_PACKAGE_NOT_READY'
const NO_RELEASE_ON_CHANNEL_CODE = 'UPDATE_NO_RELEASE_ON_CHANNEL'
const AUTO_DISMISS_NOTICE_MS = 15000
const AUTO_DISMISS_STATUSES = new Set(['not-available', 'error', 'package_not_ready'])

export function useAppUpdate(setDbUpdateStatus) {
  const [appUpdateNotice, setAppUpdateNotice] = useState({
    visible: false,
    status: '',
    version: '',
    text: '',
    percent: null,
  })
  const [appUpdateActionBusy, setAppUpdateActionBusy] = useState(false)
  const checkingRef = useRef(false)

  useEffect(() => {
    if (!appUpdateNotice.visible || !AUTO_DISMISS_STATUSES.has(appUpdateNotice.status)) return undefined
    const timer = window.setTimeout(() => {
      setAppUpdateNotice((notice) => {
        if (!notice.visible || notice.status !== appUpdateNotice.status) return notice
        return { ...notice, visible: false }
      })
    }, AUTO_DISMISS_NOTICE_MS)
    return () => window.clearTimeout(timer)
  }, [appUpdateNotice.visible, appUpdateNotice.status])

  const getFooterActionState = useCallback((status) => {
    if (status === 'manual_required') return { label: 'Release page', canInstallUpdate: false }
    if (status === 'installing') return { label: 'Installing update...', canInstallUpdate: true }
    if (status === 'downloaded') return { label: appUpdateInstallLabel(status), canInstallUpdate: true }
    if (status === 'downloading') return { label: 'Downloading...', canInstallUpdate: false }
    if (status === 'checking') return { label: 'Checking...', canInstallUpdate: false }
    if (['error', 'package_not_ready', 'not-available'].includes(status)) {
      return { label: 'Check for updates', canInstallUpdate: false }
    }
    return { label: appUpdateInstallLabel(status), canInstallUpdate: false }
  }, [])

  const logFooterTransition = useCallback((previousStatus, nextStatus, source) => {
    const actionState = getFooterActionState(nextStatus)
    console.log(
      `update-state: ${previousStatus || 'idle'} -> ${nextStatus || 'idle'} via ${source}; ` +
      `footerAction=${actionState.label}; canInstallUpdate=${actionState.canInstallUpdate}`,
    )
  }, [getFooterActionState])

  const handleUpdateStatus = useCallback(
    (status) => {
      console.log('Update status:', status)
      if (status.status === 'idle') {
        setAppUpdateActionBusy(false)
        setDbUpdateStatus({text:'',progress:0,total:0})
        setAppUpdateNotice({visible:false,status:'idle',version:'',text:'',percent:null})
      } else if (status.status === 'available') {
        setAppUpdateActionBusy(false)
        setAppUpdateNotice((notice) => {
          logFooterTransition(notice.status, 'available', 'update-status')
          return {
          visible: true,
          status: 'available',
          version: status.version || '',
          text: sanitizePercentText(`Atlas ${status.version} is available.`),
          percent: null,
          }
        })
      } else if (status.status === 'manual_required') {
        setAppUpdateActionBusy(false)
        setAppUpdateNotice({ visible: true, status: 'manual_required', version: status.version || '',
          text: sanitizePercentText(status.error || 'Manual update required.'), percent: null })
      } else if (status.status === 'downloading') {
        const percent = Number(status.percent || 0)
        const displayPercent = formatPercent(percent)
        setAppUpdateActionBusy(true)
        setDbUpdateStatus({
          text: `Downloading update: ${displayPercent}`,
          progress: percent,
          total: 100,
        })
        setAppUpdateNotice((notice) => {
          logFooterTransition(notice.status, 'downloading', 'update-status')
          return {
            ...notice,
            visible: true,
            status: 'downloading',
            version: status.version || notice.version || '',
            percent,
            text: status.version
              ? `Downloading Atlas ${status.version}: ${displayPercent}`
              : status.percent !== undefined && status.percent !== null
                ? `Downloading Atlas update: ${displayPercent}`
                : 'Downloading Atlas update...',
          }
        })
      } else if (status.status === 'downloaded') {
        setAppUpdateActionBusy(false)
        setDbUpdateStatus({ text: '', progress: 0, total: 0 })
        setAppUpdateNotice((notice) => {
          const version = status.version || notice.version || ''
          logFooterTransition(notice.status, 'downloaded', 'update-status')
          return {
            visible: true,
            status: 'downloaded',
            version,
            text: sanitizePercentText(`Atlas ${version || 'update'} is ready to install.`),
            percent: null,
          }
        })
      } else if (status.status === 'installing') {
        setAppUpdateActionBusy(true)
        setDbUpdateStatus({ text: '', progress: 0, total: 0 })
        setAppUpdateNotice((notice) => {
          const version = status.version || notice.version || ''
          logFooterTransition(notice.status, 'installing', 'update-status')
          return {
            visible: true,
            status: 'installing',
            version,
            text: 'Installing update...',
            percent: null,
          }
        })
      } else if (status.status === 'not-available') {
        setAppUpdateActionBusy(false)
        setAppUpdateNotice((notice) => {
          logFooterTransition(notice.status, 'not-available', 'update-status')
          return {
            visible: checkingRef.current,
            status: 'not-available',
            version: '',
            text: 'Atlas is up to date.',
            percent: null,
          }
        })
      } else if (status.status === 'error') {
        setAppUpdateActionBusy(false)
        setDbUpdateStatus({text:'',progress:0,total:0})
        // "No release on this channel yet" is a normal, expected state (e.g.
        // right after switching to a branch that has no build). Present it as a
        // benign, up-to-date-style notice rather than a red failure.
        if (status.code === NO_RELEASE_ON_CHANNEL_CODE) {
          setAppUpdateNotice((notice) => {
            logFooterTransition(notice.status, 'not-available', 'update-status')
            return {
              visible: true,
              status: 'not-available',
              code: status.code || '',
              version: '',
              text: sanitizePercentText(status.error || 'Atlas is up to date.'),
              percent: null,
            }
          })
          return
        }
        console.error('Update error:', status.error)
        setAppUpdateNotice((notice) => {
          const nextStatus = status.code === PACKAGE_NOT_READY_CODE ? 'package_not_ready' : 'error'
          logFooterTransition(notice.status, nextStatus, 'update-status')
          return {
            visible: true,
            status: nextStatus,
            code: status.code || '',
            version: '',
            text: sanitizePercentText(status.error || 'Update failed.'),
            percent: null,
          }
        })
      }
    },
    [logFooterTransition, setDbUpdateStatus]
  )

  const reconcileAppUpdateState = useCallback(async () => {
    const status = await window.electronAPI.getAppUpdateState?.()
    if (status?.status && status.status !== 'idle') {
      handleUpdateStatus(status)
      return status
    }
    return null
  }, [handleUpdateStatus])

  // A version-button check never downloads or installs. The same path also
  // handles retry and the Tools menu before the updater has a known release.
  const checkAppUpdate = useCallback(async () => {
    if (checkingRef.current || ['downloading', 'installing'].includes(appUpdateNotice.status)) return
    checkingRef.current = true
    setAppUpdateNotice((notice) => ({
      ...notice, visible: true, status: 'checking', code: '', text: 'Checking for updates…', percent: null,
    }))
    try {
      const result = await window.electronAPI.checkAppUpdate()
      if (!result?.success) {
        handleUpdateStatus({ status: 'error', code: result?.code, error: result?.error || 'Failed to check for updates.' })
        return
      }
      if (!await reconcileAppUpdateState()) {
        handleUpdateStatus({ status: 'not-available' })
      }
    } catch (error) {
      handleUpdateStatus({ status: 'error', error: error.message })
    } finally {
      checkingRef.current = false
    }
  }, [appUpdateNotice.status, handleUpdateStatus, reconcileAppUpdateState])

  const handleAppUpdateAction = useCallback(async (clickedVersion) => {
    if (appUpdateActionBusy || checkingRef.current) return
    if (!['available', 'downloaded'].includes(appUpdateNotice.status) || !clickedVersion) return checkAppUpdate()
    try {
      setAppUpdateActionBusy(true)
      const latestStatus = await reconcileAppUpdateState()
      // A newer offer appeared while this action was being reconciled. Do
      // not install a different release from the one the user clicked.
      if (latestStatus?.version && latestStatus.version !== clickedVersion) return
      const effectiveStatus = latestStatus?.status || appUpdateNotice.status
      if (effectiveStatus === 'installing' || effectiveStatus === 'downloading' || effectiveStatus === 'checking') {
        return
      }
      if (!['available', 'downloaded'].includes(effectiveStatus)) {
        await checkAppUpdate()
        return
      }

      if (effectiveStatus === 'downloaded') {
        const result = await window.electronAPI.installAppUpdate()
        if (!result?.success) {
          throw new Error(result?.error || 'Failed to update Atlas')
        }
        return
      }

      if (effectiveStatus === 'available') {
        const result = await window.electronAPI.downloadAndInstallAppUpdate()
        if (!result?.success) {
          if (result?.code === 'UPDATE_WINDOWS_BRIDGE_REQUIRED') {
            await reconcileAppUpdateState()
            return
          }
          if (result?.code === PACKAGE_NOT_READY_CODE) {
            setAppUpdateNotice({
              visible: true,
              status: 'package_not_ready',
              code: result.code,
              version: '',
              text: sanitizePercentText(result.error || 'Update package is not ready yet. Please try again in a few minutes.'),
              percent: null,
            })
            return
          }
          throw new Error(result?.error || 'Failed to update Atlas')
        }
        setAppUpdateNotice((notice) => ({
          ...notice,
          visible: true,
          status: 'downloading',
          code: '',
          percent: null,
          text: notice.version
            ? `Downloading Atlas ${notice.version}...`
            : 'Downloading update...',
        }))
        await reconcileAppUpdateState()
      }
    } catch (error) {
      console.error('App update action failed:', error)
      setAppUpdateNotice({
        visible: true,
        status: 'error',
        code: '',
        version: '',
        text: sanitizePercentText(error.message || 'App update failed.'),
        percent: null,
      })
    } finally {
      setAppUpdateActionBusy(false)
    }
  }, [appUpdateActionBusy, appUpdateNotice.status, checkAppUpdate, reconcileAppUpdateState])

  return {
    appUpdateNotice,
    checkAppUpdate,
    appUpdateActionBusy,
    handleUpdateStatus,
    handleAppUpdateAction,
  }
}
