/** Whether a file is another user's than this process's: what is in it, this person did not say. Windows names no owner, and there
 *  the home it lies in alone tells. */
export const isAnothers = ({ uid }: { uid: bigint }): boolean => process.getuid !== undefined && uid !== BigInt(process.getuid())
