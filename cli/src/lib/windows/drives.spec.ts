import { describe, expect, it, vi } from 'vitest'
import { createDrives, isDriveRoot, isWindowsOwn } from './drives.js'
import { systemProgram } from './powershell.js'

describe('the drives of a Windows computer', () => {
  it('are what Windows lists, whatever language it says it in, and none is asked anything', async () => {
    for (const said of ['\r\nDrives: C:\\ D:\\ Z:\\ \r\n', '\r\nLaufwerke: C:\\ D:\\ Z:\\ \r\n', 'Drives: C:\\\0D:\\\0Z:\\\0']) {
      const run = vi.fn(async () => said)
      expect(await createDrives(run)()).toEqual(['C:\\', 'D:\\', 'Z:\\'])
      expect(run).toHaveBeenCalledWith(systemProgram('fsutil.exe'), ['fsinfo', 'drives'])
    }
  })

  it('are read once for all who ask meanwhile, and anew for the next', async () => {
    let end!: (said: string) => void
    const run = vi.fn(() => new Promise<string>((resolve) => { end = resolve }))
    const drives = createDrives(run), both = [drives(), drives()]
    end('Drives: C:\\')
    expect(await Promise.all(both)).toEqual([['C:\\'], ['C:\\']])
    expect(run).toHaveBeenCalledTimes(1)
    const next = drives()
    end('Drives: C:\\ E:\\')
    expect(await next).toEqual(['C:\\', 'E:\\'])
  })

  it('could not be read: none is made up, and the next who asks has them read again', async () => {
    const run = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error('timed out')).mockResolvedValueOnce('Error: denied').mockResolvedValueOnce('Drives: C:\\')
    const drives = createDrives(run)
    await expect(drives()).rejects.toThrow()
    await expect(drives()).rejects.toThrow()
    expect(await drives()).toEqual(['C:\\'])
  })

  it('what Windows keeps for itself at the top of one is told from a person\'s folders', () => {
    expect(['$RECYCLE.BIN', '$WinREAgent', 'System Volume Information', 'SYSTEM VOLUME INFORMATION'].filter(isWindowsOwn)).toHaveLength(4)
    expect(['Users', 'work', 'System', 'cash$', 'PerfLogs'].filter(isWindowsOwn)).toEqual([])
  })

  it('a drive\'s own top, and no folder, share or device', () => {
    expect(['C:\\', 'd:\\'].map(isDriveRoot)).toEqual([true, true])
    expect(['C:\\work', 'C:', '\\\\host\\share\\', '\\\\?\\C:\\', '/', ''].map(isDriveRoot)).toEqual([false, false, false, false, false, false])
  })
})
