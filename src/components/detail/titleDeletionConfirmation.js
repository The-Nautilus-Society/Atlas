export function titleDeletionConfirmation(game, deleteFiles, { runDialogAction, showAlert, onSuccess, checkboxDefaultChecked = false, onCheckboxChange, confirmOnEnter = false }) {
  const paths = (game.versions || []).map(version => version.game_path).filter(Boolean)
  const pathList = paths.length ? `\n\nFolders to delete:\n${paths.join('\n')}` : '\n\nNo linked folders were found.'
  return {
    title: deleteFiles ? 'Delete title and files' : 'Remove title from library',
    body: deleteFiles
      ? `Delete "${game.title}" and all linked files from disk?${pathList}\n\nThis cannot be undone.`
      : `Remove "${game.title}" from the local library?\n\nGame files will be kept on disk.`,
    confirmLabel: deleteFiles ? 'Delete Everything' : 'Remove Title',
    tone: 'danger',
    checkboxLabel: 'Also delete the remaining artwork folder, including custom files inside it',
    checkboxDefaultChecked,
    onCheckboxChange,
    confirmOnEnter,
    onConfirm: async (deleteArtworkFolder) => {
      let result
      await runDialogAction(async () => {
        try {
          result = await window.electronAPI.deleteTitle({ recordId: game.record_id, deleteFiles, deleteArtworkFolder })
        } catch (error) {
          result = { success: false, error: error.message }
        }
        if (result?.success) onSuccess?.()
      })
      if (!result?.success) showAlert(deleteFiles ? 'Delete failed' : 'Remove failed', result?.error || 'Unknown error')
    },
  }
}
