package com.journiv.shell

import com.journiv.shell.SingleSignOnRequest.Outcome
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SingleSignOnTest {
    @Test
    fun `sends a challenge but not the verifier`() {
        val request = SingleSignOnRequest()
        val url = request.loginUrl(ServerAddress.parse("https://sso.example.com")!!)
        val (path, queryText) = url.split("?")
        val query = queryText.split("&").associate { it.substringBefore("=") to it.substringAfter("=") }
        assertEquals("https://sso.example.com/api/v1/auth/oidc/login", path)
        assertEquals("mobile", query["client"])
        assertEquals(request.state, query["app_state"])
        // The server's own rules (app/api/v1/endpoints/oidc.py).
        assertTrue(query["app_challenge"]!!.matches(Regex("[A-Za-z0-9_-]{43}")))
        assertTrue(request.verifier.matches(Regex("[A-Za-z0-9_-]{43}")))
        assertTrue(request.state.matches(Regex("[A-Za-z0-9_-]{32}")))
        assertFalse(request.verifier in url)
        assertNotEquals(request.verifier, SingleSignOnRequest().verifier)
    }

    @Test
    fun `accepts only its own answer`() {
        val request = SingleSignOnRequest()
        fun outcome(query: String) = request.outcome("journiv://oidc-finish?$query")
        val mine = "app_state=${request.state}"
        assertEquals(Outcome.Ticket("t1"), outcome("ticket=t1&$mine"))
        assertEquals(Outcome.Refused("account_inactive"), outcome("error=account_inactive&$mine"))
        assertEquals(Outcome.Refused("server_error"), outcome("ticket=&$mine"))
        assertEquals(Outcome.Invalid, outcome("ticket=t1&app_state=someone-elses"))
        assertEquals(Outcome.Invalid, outcome("ticket=t1"))
        assertEquals(Outcome.Invalid, request.outcome("journiv://elsewhere?ticket=t1&$mine"))
        assertEquals(Outcome.Invalid, request.outcome("https://oidc-finish?ticket=t1&$mine"))
        assertEquals(Outcome.Invalid, request.outcome("not an address"))
    }
}
