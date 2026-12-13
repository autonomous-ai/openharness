'use strict'

/** One team's points for one round from Quizthimble's export, where every mark is text: "1", "0" or "0.5". */
function roundPoints(night, team, round) {
  const sheet = night.scores.find((s) => s.team === team.id && s.round === round.n)
  const points = sheet ? sheet.marks.reduce((sum, mark) => sum + parseInt(mark, 10), 0) : 0
  // A team's joker doubles the round it was played on.
  return team.joker === round.n ? points * 2 : points
}

/** A night's leaderboard, highest first: each team's round points, total and place. Level teams share a place, as on
 *  the board: 1, 2, 2, 4. */
function scoreNight(night) {
  const teams = night.teams.map((team) => {
    const rounds = night.rounds.map((round) => roundPoints(night, team, round))
    return { team: team.name, rounds, total: rounds.reduce((sum, points) => sum + points, 0) }
  })
  teams.sort((a, b) => b.total - a.total || a.team.localeCompare(b.team))
  teams.forEach((t, i) => {
    t.place = i > 0 && t.total === teams[i - 1].total ? teams[i - 1].place : i + 1
  })
  return teams
}

module.exports = { scoreNight }
