package com.solana.mobilewalletadapter.walletlib.authorization;

import android.net.Uri;

import androidx.annotation.NonNull;

public class TestAuthRecords {
    @NonNull
    public static AuthRecord create(@NonNull String identityName,
                                    @NonNull Uri identityUri,
                                    @NonNull Uri iconUri,
                                    @NonNull String chain) {
        final IdentityRecord identity = new IdentityRecord.IdentityRecordBuilder()
                .setId(1)
                .setName(identityName)
                .setUri(identityUri)
                .setRelativeIconUri(iconUri)
                .setSecretKeyCiphertext(new byte[] { 1 })
                .setSecretKeyIV(new byte[] { 1 })
                .build();
        final AccountRecord account = new AccountRecord(1, 1, new byte[32], null, null, null, null);
        final long now = System.currentTimeMillis();
        return new AuthRecord(1, identity, new AccountRecord[] { account }, chain, new byte[0],
                null, 1, now, now + 60_000L);
    }

    private TestAuthRecords() {}
}
