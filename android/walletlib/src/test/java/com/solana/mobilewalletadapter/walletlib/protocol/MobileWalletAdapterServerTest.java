package com.solana.mobilewalletadapter.walletlib.protocol;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;

import android.os.Looper;

import androidx.annotation.NonNull;

import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

@RunWith(RobolectricTestRunner.class)
public class MobileWalletAdapterServerTest {

    private final List<JSONObject> mSent = new ArrayList<>();
    private boolean mHandlerInvoked;
    private MobileWalletAdapterServer mServer;

    @Before
    public void setUp() {
        final MobileWalletAdapterConfig config = new MobileWalletAdapterConfig(
                1, 1, new Object[] { "legacy" }, 0L, new String[] {});
        mServer = new MobileWalletAdapterServer(config, Looper.getMainLooper(),
                new MobileWalletAdapterServer.MethodHandlers() {
                    @Override
                    public void authorize(@NonNull MobileWalletAdapterServer.AuthorizeRequest request) {
                        mHandlerInvoked = true;
                    }

                    @Override
                    public void deauthorize(@NonNull MobileWalletAdapterServer.DeauthorizeRequest request) {
                        mHandlerInvoked = true;
                    }

                    @Override
                    public void signTransactions(@NonNull MobileWalletAdapterServer.SignTransactionsRequest request) {
                        mHandlerInvoked = true;
                    }

                    @Override
                    public void signMessages(@NonNull MobileWalletAdapterServer.SignMessagesRequest request) {
                        mHandlerInvoked = true;
                    }

                    @Override
                    public void signAndSendTransactions(@NonNull MobileWalletAdapterServer.SignAndSendTransactionsRequest request) {
                        mHandlerInvoked = true;
                    }
                });
        mServer.receiverConnected(message -> {
            try {
                mSent.add(new JSONObject(new String(message, StandardCharsets.UTF_8)));
            } catch (JSONException e) {
                throw new AssertionError(e);
            }
        });
    }

    private void receive(@NonNull String method, @NonNull String params) {
        final String request = "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"" + method +
                "\",\"params\":" + params + "}";
        mServer.receiverMessageReceived(request.getBytes(StandardCharsets.UTF_8));
    }

    private void assertSingleInvalidParamsResponse() throws JSONException {
        assertEquals(1, mSent.size());
        final JSONObject response = mSent.get(0);
        assertEquals(1, response.getInt("id"));
        assertFalse(response.has("result"));
        assertEquals(JsonRpc20Server.ERROR_INVALID_PARAMS,
                response.getJSONObject("error").getInt("code"));
        assertFalse(mHandlerInvoked);
    }

    @Test
    public void testGetCapabilitiesWithNonEmptyParamsSendsOnlyError() throws JSONException {
        receive("get_capabilities", "{\"unexpected\":true}");

        assertSingleInvalidParamsResponse();
    }

    @Test
    public void testSignMessagesWithoutAddressesRespondsInvalidParams() throws JSONException {
        receive("sign_messages", "{\"payloads\":[\"AAAA\"]}");

        assertSingleInvalidParamsResponse();
    }

    @Test
    public void testSignMessagesWithNullAddressRespondsInvalidParams() throws JSONException {
        receive("sign_messages", "{\"payloads\":[\"AAAA\"],\"addresses\":[null]}");

        assertSingleInvalidParamsResponse();
    }

    @Test
    public void testAuthorizeWithInvalidSignInNonceRespondsInvalidParams() throws JSONException {
        receive("authorize", "{\"sign_in_payload\":{\"nonce\":\"!\"}}");

        assertSingleInvalidParamsResponse();
    }

    @Test
    public void testAuthorizeWithInvalidSignInIssuedAtRespondsInvalidParams() throws JSONException {
        receive("authorize", "{\"sign_in_payload\":{\"issuedAt\":\"not-a-date\"}}");

        assertSingleInvalidParamsResponse();
    }

    @Test
    public void testAuthorizeWithMalformedChainRespondsInvalidParams() throws JSONException {
        receive("authorize", "{\"chain\":\"solana\"}");

        assertSingleInvalidParamsResponse();
    }

    @Test
    public void testAuthorizeWithUnknownClusterRespondsInvalidParams() throws JSONException {
        receive("authorize", "{\"cluster\":\"not-a-cluster\"}");

        assertSingleInvalidParamsResponse();
    }
}
