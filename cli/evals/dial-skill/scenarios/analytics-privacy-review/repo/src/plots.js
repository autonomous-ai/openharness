export function savePlot(analytics, plot) {
  const cropCount = plot.beds.reduce((sum, bed) => sum + bed.crops.length, 0)
  analytics.track('plot_saved', { bed_count: plot.beds.length, crop_count: cropCount, notes: plot.notes ?? '' })
  return { saved: true, cropCount }
}
