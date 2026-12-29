package com.sorrelquay.ferry.data

/** Tickets kept on the phone since 4.12, so the gangway scan works with no signal. */
object TicketStore {
    private val tickets = mutableListOf<Ticket>()

    fun saved(): List<Ticket> = tickets.sortedBy { it.departsAt }

    fun keep(ticket: Ticket) {
        tickets.removeAll { it.reference == ticket.reference }
        tickets += ticket
    }
}

data class Ticket(val reference: String, val route: String, val departsAt: Long, val qr: String)
