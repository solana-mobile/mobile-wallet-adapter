package com.solana.mobilewalletadapter.walletlib.authorization;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;

import android.database.sqlite.SQLiteDatabase;

import androidx.test.core.app.ApplicationProvider;

import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

@RunWith(RobolectricTestRunner.class)
public class AuthorizationsDaoTest {

    @Test
    public void testGetAuthorizationForRecordOwnedByOtherIdentityReturnsNull() {
        final AuthIssuerConfig config = new AuthIssuerConfig("Test");
        final SQLiteDatabase db = new AuthDatabase(
                ApplicationProvider.getApplicationContext(), config).getWritableDatabase();
        final IdentityRecordDao identityRecordDao = new IdentityRecordDao(db);
        final AuthorizationsDao authorizationsDao = new AuthorizationsDao(db, config);
        final WalletUriBaseDao walletUriBaseDao = new WalletUriBaseDao(db);

        final long identityIdA = identityRecordDao.insert("App A", "https://a.example.com",
                "favicon.ico", new byte[] { 1 }, new byte[] { 1 });
        final long identityIdB = identityRecordDao.insert("App B", "https://b.example.com",
                "favicon.ico", new byte[] { 2 }, new byte[] { 2 });
        final IdentityRecord identityA = identityRecordDao.findIdentityById(Long.toString(identityIdA));
        final IdentityRecord identityB = identityRecordDao.findIdentityById(Long.toString(identityIdB));
        final int walletUriBaseId = (int) walletUriBaseDao.insert(null);
        final long authRecordId = authorizationsDao.insert((int) identityIdB,
                System.currentTimeMillis(), "solana:mainnet", walletUriBaseId, new byte[0]);
        new AccountRecordsDao(db).insert(authRecordId, new byte[32], null, null, null, null);

        assertNull(authorizationsDao.getAuthorization(identityA, Long.toString(authRecordId)));
        final AuthRecord authRecord =
                authorizationsDao.getAuthorization(identityB, Long.toString(authRecordId));
        assertNotNull(authRecord);
        assertEquals(identityB, authRecord.identity);
    }
}
